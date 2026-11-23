import cv2, numpy as np, base64, json
im=cv2.imread('/mnt/user-data/uploads/IMG_1756.jpeg',0)
_,dark=cv2.threshold(im,110,255,cv2.THRESH_BINARY_INV)
cnts,hier=cv2.findContours(dark,cv2.RETR_CCOMP,cv2.CHAIN_APPROX_NONE)
outer=max(range(len(cnts)),key=lambda i:cv2.contourArea(cnts[i]) if hier[0][i][3]==-1 else 0)
holes=[i for i in range(len(cnts)) if hier[0][i][3]==outer and cv2.contourArea(cnts[i])>500]
def smooth(c,s):                                  # remove JPEG stair-steps, keep the design
    p=c[:,0,:].astype(np.float64); n=len(p); k=int(s*3)*2+1; ker=cv2.getGaussianKernel(k,s).ravel()
    e=np.concatenate([p[-k:],p,p[:k]]); return np.stack([np.convolve(e[:,j],ker,'same')[k:k+n] for j in (0,1)],1)
def resample(p,step):
    q=np.vstack([p,p[:1]]); seg=np.hypot(*np.diff(q,axis=0).T); L=np.concatenate([[0],np.cumsum(seg)]); n=max(60,int(L[-1]/step))
    t=np.linspace(0,L[-1],n,endpoint=False); return np.stack([np.interp(t,L,q[:,0]),np.interp(t,L,q[:,1])],1)
shapes=[resample(smooth(cnts[i],1.6),2.4) for i in holes]
allp=np.concatenate(shapes); x0,y0=allp.min(0); x1,y1=allp.max(0); cx,cy=(x0+x1)/2,(y0+y1)/2; half=(x1-x0)/2
out=[]
for p in shapes:
    q=np.stack([(p[:,0]-cx)/half,-(p[:,1]-cy)/half],1)                 # y up, logo width = 2
    a=0.5*np.sum(q[:,0]*np.roll(q[:,1],-1)-np.roll(q[:,0],-1)*q[:,1])
    if a<0: q=q[::-1]                                                    # counter-clockwise
    out.append(q)
out.sort(key=lambda q:-q[:,1].mean())                                    # [0]=upper piece, [1]=lower piece
enc=[base64.b64encode(np.round(q*10000).astype('<i2').tobytes()).decode() for q in out]
json.dump({"pts":[len(q) for q in out],"b64":enc,"aspect":float((y1-y0)/(x1-x0))},open('contours.json','w'))
print("points per piece",[len(q) for q in out],"bytes",sum(len(e) for e in enc),"height/width",round((y1-y0)/(x1-x0),3))
# ---- brand assets from the very same outlines ----
import os; os.makedirs('/mnt/user-data/outputs/MAZ_FINAL/brand',exist_ok=True)
def draw(sz,fg,bg,scale=0.76,rounded=0):
    ss=3; S=sz*ss; img=np.zeros((S,S,3),np.uint8); img[:]=bg
    if rounded:
        m=np.zeros((S,S),np.uint8); cv2.rectangle(m,(0,0),(S-1,S-1),255,-1,cv2.LINE_AA)
        r=int(S*0.225); m[:]=0; cv2.rectangle(m,(r,0),(S-r,S),255,-1); cv2.rectangle(m,(0,r),(S,S-r),255,-1)
        for c in [(r,r),(S-r,r),(r,S-r),(S-r,S-r)]: cv2.circle(m,c,r,255,-1,cv2.LINE_AA)
    for q in out:
        pts=np.round(np.stack([q[:,0]*S*scale/2+S/2,-q[:,1]*S*scale/2+S/2],1)*1).astype(np.int32); cv2.fillPoly(img,[pts],fg,cv2.LINE_AA)
    img=cv2.resize(img,(sz,sz),interpolation=cv2.INTER_AREA)
    if rounded:
        mm=cv2.resize(m,(sz,sz),interpolation=cv2.INTER_AREA); rgba=np.dstack([img,mm]); return rgba
    return img
cv2.imwrite('/mnt/user-data/outputs/MAZ_FINAL/brand/caspier_mark_white_on_black_1024.png',draw(1024,(255,255,255),(0,0,0)))
cv2.imwrite('/mnt/user-data/outputs/MAZ_FINAL/brand/caspier_mark_black_on_white_1024.png',draw(1024,(0,0,0),(255,255,255)))
cv2.imwrite('/mnt/user-data/outputs/MAZ_FINAL/brand/caspier_bot_avatar_640.png',draw(640,(255,255,255),(0,0,0),0.62))
cv2.imwrite('/mnt/user-data/outputs/MAZ_FINAL/brand/caspier_app_icon_512.png',draw(512,(255,255,255),(0,0,0),0.62,rounded=1))
vb=1000; paths="".join("M"+" L".join(f"{(x*0.5+0.5)*vb:.1f},{(0.5-y*0.5*1)*vb:.1f}" for x,y in q)+"Z " for q in out)
open('/mnt/user-data/outputs/MAZ_FINAL/brand/caspier_mark.svg','w').write(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {vb} {vb}"><path d="{paths}" fill="#000"/></svg>')
Image=__import__('PIL.Image',fromlist=['Image'])
a=Image.open('/mnt/user-data/outputs/MAZ_FINAL/brand/caspier_mark_white_on_black_1024.png').resize((400,400)); b=Image.open('/mnt/user-data/outputs/MAZ_FINAL/brand/caspier_mark_black_on_white_1024.png').resize((400,400))
s=Image.new('RGB',(800,400)); s.paste(a,(0,0)); s.paste(b,(400,0)); s.save('brand_preview.png')
