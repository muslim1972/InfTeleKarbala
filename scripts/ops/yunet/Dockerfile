FROM scratch
COPY runtime/ /
COPY worker.py /opt/worker.py
ENV OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 OPENCV_IO_MAX_IMAGE_PIXELS=1048576 OPENCV_LOG_LEVEL=ERROR PSYCOPG_IMPL=binary
USER 1001:1001
HEALTHCHECK --interval=15s --timeout=3s --start-period=5s CMD ["/usr/bin/python3.12","-I","-B","-c","import os,time,sys;sys.exit(time.time()-os.stat('/tmp/ready').st_mtime>10)"]
ENTRYPOINT ["/usr/bin/python3.12","-I","-B","-u","/opt/worker.py"]
