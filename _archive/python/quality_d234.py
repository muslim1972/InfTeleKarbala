import sys, pathlib, collections, time, json
root=pathlib.Path(sys.argv[1])
sys.path.insert(0,str(root/'deps'))
import cv2 as c,numpy as np
from PIL import Image
c.setNumThreads(2)
det=c.FaceDetectorYN.create(str(root/'yunet.onnx'),'',(256,256),0.8)
seen=set();stats=collections.Counter();sizes=collections.Counter();vals=[]
while True:
 files=set((root/'frames').iterdir())-seen
 for f in files:
  if f.stat().st_size==0:stats['decode_fail']+=1;seen.add(f);continue
  try:
   im=Image.open(f);fmt=im.format; model=im.getexif().get(272)
   a=np.asarray(im.convert('RGB'))
  except Exception:
   stats['decode_fail']+=1;seen.add(f);continue
  seen.add(f);stats[fmt]+=1;stats['model_tag']+=int(bool(model))
  h,w=a.shape[:2];sizes[f'{w}x{h}']+=1
  k=256/max(h,w);b=np.zeros((256,256,3),np.uint8)
  xw,yh=round(w*k),round(h*k);b[:yh,:xw]=c.resize(a[:,:,::-1],(xw,yh))
  faces=det.detect(b)[1]
  if faces is None:stats['no_detection']+=1;continue
  stats['multiple']+=int(len(faces)>1)
  x,y,u,v=map(int,max(faces,key=lambda z:z[2]*z[3])[:4])
  g=c.cvtColor(b,c.COLOR_BGR2GRAY)[max(0,y):min(y+v,yh),max(0,x):min(x+u,xw)]
  if not g.size:continue
  vals.append([u/xw,g.mean(),g.std(),c.Laplacian(g,c.CV_32F).var(),u/k])
  stats['dark_below60']+=int(g.mean()<60);stats['bright_above190']+=int(g.mean()>190);stats['small_below25pct']+=int(u/xw<.25);stats['large_above60pct']+=int(u/xw>.6)
 if vals:
  out=[len(seen),len(vals),stats,sizes.most_common(12),np.round(np.percentile(vals,[5,50,95],axis=0),3).tolist()]
  (root/'summary.json').write_text(json.dumps(out))
 if len(seen)>=len(list((root/'frames').iterdir())):break
 time.sleep(2)
print(out)
