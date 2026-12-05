import sys
def entry(name, mode, maj=0, minor=0):
    data=name.encode()+b'\0'
    hdr=b'070701'+''.join(f'{n:08x}' for n in [0,mode,0,0,1,0,0,0,0,maj,minor,len(data),0]).encode()
    v=hdr+data
    return v+b'\0'*((-len(v))%4)
sys.stdout.buffer.write(entry('dev',0o40755)+entry('dev/console',0o20600,5,1)+entry('dev/ttyS0',0o20600,4,64)+entry('dev/null',0o20666,1,3)+entry('TRAILER!!!',0))

