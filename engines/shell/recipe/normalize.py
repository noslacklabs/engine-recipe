"""Normalize mtimes in the serialized newc stream, including appended devices."""
import sys
b=bytearray(sys.stdin.buffer.read())
i=0
while i<len(b):
    if b[i]==0:
        i+=1
        continue
    assert b[i:i+6]==b'070701', (i,b[i:i+8])
    size=int(b[i+54:i+62],16)
    namesize=int(b[i+94:i+102],16)
    b[i+46:i+54]=f'{1743465600:08x}'.encode()
    data_start=(i+110+namesize+3)&~3
    i=(data_start+size+3)&~3
sys.stdout.buffer.write(b)

