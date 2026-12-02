import json, sys, re
from PIL import Image
d = sys.argv[1]
def lum(c):
    def f(v):
        v /= 255; return v/12.92 if v <= .03928 else ((v+.055)/1.055)**2.4
    return .2126*f(c[0]) + .7152*f(c[1]) + .0722*f(c[2])
def cr(a, b):
    x, y = lum(a), lum(b); return (max(x, y)+.05)/(min(x, y)+.05)
worst = {}
for m in json.load(open(d+'/meta.json')):
    im = Image.open(m['file']).convert('RGB'); sc = im.width/390
    for t in m['items']:
        box = (int((t['x']-3)*sc), int((t['y']-3)*sc), int((t['x']+t['w']+3)*sc), int((t['y']+t['h']+3)*sc))
        px = list(im.crop(box).get_flattened_data())
        med = tuple(sorted(p[k] for p in px)[len(px)//2] for k in range(3))
        fg = [float(x) for x in re.findall(r'[\d.]+', t['color'])[:3]]
        if t['color'].startswith('color('): fg = [x*255 for x in fg]
        r = cr(fg, med); key = (m['theme'], 'ACTIVE' if t['active'] else 'inactive')
        if key not in worst or r < worst[key][0]: worst[key] = (r, m['view'], t['nav'], [round(x) for x in fg], med)
        if t['active']: print(m['theme'].ljust(5), t['nav'].ljust(9), 'ACTIVE  ', 'fg', [round(x) for x in fg], 'bg', med, 'ratio %.2f' % r)
print('--- worst case'); [print(k, '%.2f' % v[0], v[1:]) for k, v in worst.items()]
