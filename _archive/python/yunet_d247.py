"""D247. Offline single-worker YuNet test. No network or database access."""
import time
clock = time.perf_counter
start = clock()
import os, sys, json, resource, random, re
from pathlib import Path
from collections import Counter
sys.path.insert(0, str(Path.cwd()/'deps'))
import cv2 as cv
import numpy as np

arrivals = {"am":[9419,13277,34166,37293,40886,43595,44315,44511,51879,56023,56769,59067,60000],"pm":[915,5175,5199,8883,10780,12302,14469,14641,16637,19318,25420,25819,27297,27799,27877,28569,28844,30499,31655,31865,33361,33444,34408,36384,38593,40875,42129,43107,43761,44630,45284,47999,48570,57869,60000]}
cv.setNumThreads(1)
cv.ocl.setUseOpenCL(False)
detector = cv.FaceDetectorYN.create('yunet.onnx','',(256,256),0.8)
init = (clock()-start)*1000
root = Path(sys.argv[1])
rng = random.Random(247)
def emit(**data):
    print(json.dumps(data), flush=True)

def cpu():
    with open('/proc/stat') as f:
        a=list(map(int,f.readline().split()[1:9]))
    return sum(a),a[3]+a[4]

def resources():
    with open('/proc/meminfo') as f:
        mem = next(int(line.split()[1]) for line in f if line.startswith('MemAvailable:'))/1024
    load=os.getloadavg()[0]
    if mem<1800 or load>3.2:
        raise SystemExit('Load guard: stop')
    return [round(load,2),round(mem)]

def process(p):
    with p.open('rb') as f:
        buf=f.read(524289)
    if not 0<len(buf)<=524288: return -1
    img=cv.imdecode(np.frombuffer(buf,np.uint8),cv.IMREAD_COLOR)
    if img is None: return -1
    h,w=img.shape[:2]
    k=256/max(h,w)
    x,y=round(w*k),round(h*k)
    if min(x,y)<1: return -1
    frame=np.zeros((256,256,3),np.uint8)
    frame[:y,:x]=cv.resize(img,(x,y))
    faces=detector.detect(frame)[1]
    return 0 if faces is None else len(faces)

resources()
paths=[]
for folder in root.iterdir():
    if not re.fullmatch(r'snapshot_[0-9]+_[a-z0-9]+\.(jpg|webp|png)',folder.name) or folder.is_symlink() or not folder.is_dir():
        continue
    for p in folder.iterdir():
        if not p.is_symlink() and re.fullmatch('[0-9a-f-]{36}',p.name) and p.is_file():
            paths.append(p)
rng.shuffle(paths)
if len(paths)<1000: raise SystemExit('Not enough images')
t=clock()
process(paths[0])
emit(version=cv.__version__,init_ms=round(init,2),first_ms=round((clock()-t)*1000,2),available=len(paths),resources=resources())
idx=0

def run(label,offsets):
    global idx
    resources()
    counts=Counter()
    wall=[]; waits=[]; total=[]
    a=cpu(); cpu0=time.process_time()
    t0=clock()
    guard=t0
    for offset in offsets:
        target=t0+offset/1000
        delay=target-clock()
        if delay>0: time.sleep(delay)
        if clock()>guard:
            resources()
            guard=clock()+1
        if clock()-target>2: raise SystemExit('Queue guard: stop')
        t=clock()
        try: n=process(paths[idx%len(paths)])
        except (OSError,cv.error): n=-1
        end=clock()
        idx+=1
        counts[min(n,2)]+=1
        wall.append((end-t)*1000)
        waits.append((t-target)*1000)
        total.append((end-target)*1000)
    elapsed=clock()-t0
    used=time.process_time()-cpu0
    b=cpu()
    def stats(vals):
        return np.round(np.percentile(vals,[50,95,99,100]),2).tolist()
    emit(test=label,n=len(total),counts=counts,service=stats(wall),wait=stats(waits),e2e=stats(total),
         elapsed=round(elapsed,3),cpu_ms=round(used*1000/len(total),3),
         cpu_core_pct=round(100*used/elapsed,2),
         host_busy=round(100*(1-(b[1]-a[1])/max(1,b[0]-a[0])),2),
         peak_mib=round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss/1024,2),resources=resources())

run('pm',arrivals['pm'])
run('am',arrivals['am'])
for scale in [10,50]:
    run('pm_x'+str(scale),[(i*60000+t)/scale for i in range(scale) for t in arrivals['pm']])
run('1000_minute',[60*i for i in range(1000)])
run('50_second',[20*i for i in range(1000)])
for size in [4,10,35,100]:
    run('simultaneous_'+str(size),[rep*1500 for rep in range(5) for _ in range(size)])
emit(done=True,processed=idx)
