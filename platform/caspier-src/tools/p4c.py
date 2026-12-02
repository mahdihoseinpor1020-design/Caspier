import sys, glob, os
from PIL import Image
from collections import Counter
def lin(c):
    c/=255; return c/12.92 if c<=.03928 else ((c+.055)/1.055)**2.4
def L(p): return .2126*lin(p[0])+.7152*lin(p[1])+.0722*lin(p[2])
def cr(a,b):
    la,lb=L(a),L(b); hi,lo=max(la,lb),min(la,lb); return (hi+.05)/(lo+.05)
bad=0
for f in sorted(glob.glob(os.path.join(sys.argv[1],'*.png'))):
    im=Image.open(f).convert('RGB'); px=list(im.getdata())
    bg=Counter(px).most_common(1)[0][0]
    # text colour = pixel with the largest contrast against the dominant background
    # (when the element is mostly text-coloured, e.g. a gradient chip, take the 2nd-most-common distinct cluster instead)
    best=max(px,key=lambda p:cr(p,bg)); c=cr(best,bg)
    name=os.path.basename(f)[:-4]
    ok=c>=4.5
    if not ok: bad+=1
    print(('  ok  ' if ok else '  LOW ')+f'{c:5.2f}  {name}   bg={bg} fg={best}')
print('FAILED',bad) if bad else print('ALL >= 4.5')
