import numpy as np
from PIL import Image, ImageOps
def prep(path, crop, W=900):
    im=Image.open(path).convert('RGB'); w,h=im.size
    im=im.crop((int(w*crop[0]),int(h*crop[1]),int(w*crop[2]),int(h*crop[3])))
    return im.resize((W,int(W*im.size[1]/im.size[0])),Image.LANCZOS)
def lum(im): return np.asarray(ImageOps.autocontrast(ImageOps.grayscale(im),cutoff=1),float)/255
def feather(shape,cx,cy,rx,ry,soft=.25):
    H,W=shape; y,x=np.mgrid[0:H,0:W]; d=np.hypot((x/W-cx)/rx,(y/H-cy)/ry)
    return np.clip((1-d)/soft,0,1)
