"""Draw Luma's iridescent glass mark. Regenerate from the repo root with numpy and Pillow."""
import numpy as np
from PIL import Image, ImageDraw
from pathlib import Path

size=1160
y,x=np.mgrid[-1.065:1.065:complex(size),-1.065:1.065:complex(size)]
r=np.hypot(x,y)
a=np.arctan2(y,x)
z=np.sqrt(np.clip(1-r*r,0,1))
def gradient(t,*points):
    stops,colors=zip(*points)
    cols=np.array([list(bytes.fromhex(c)) for c in colors])
    return np.stack([np.interp(t,stops,c) for c in cols.T],axis=2)
def glow(cx,cy,rx,ry,angle=0):
    dx,dy=x-cx,y-cy
    u=dx*np.cos(angle)+dy*np.sin(angle)
    v=dy*np.cos(angle)-dx*np.sin(angle)
    return np.exp(-((u/rx)**2+(v/ry)**2))
def blend(color,weight):
    global img
    w=np.clip(weight,0,1)[...,None]
    img=img*(1-w)+color*w

# Light refracts around two suspended waves.
t=y*.68+x*.28+.36*np.sin(x*3.2+y*1.5+z*2.1)
img=gradient(t,(-1.1,'08756a'),(-.76,'19a4aa'),(-.37,'48dacb'),(.05,'adfae3'),(.38,'dff9dc'),(.52,'65e5d5'),(.91,'00878b'))
blend([9,112,139],.88*glow(-.48,.2,.7,.35,-.8))
blend([255,255,246],.9*glow(-.24,-.56,.68,.2,-.35))
blend([253,238,179],.9*glow(.67,.38,.22,.61,.44))
blend([27,110,164],.68*glow(-.2,.66,.7,.36,.25))
p=y-.09+.38*np.sin(x*2.45+.4*z)+.24*x-.12*x*x
curve=gradient(p,(-.12,'f7ffef'),(-.04,'dbfff5'),(.004,'e8fff3'),(.016,'84f2d3'),(.1,'1ed9bb'),(.28,'08aeb0'),(.54,'016b81'),(.84,'5ae6d4'),(1.2,'dcffdd'))
blend(curve,(1/(1+np.exp(-p*32)))*(.91-.38*x))
blend([192,255,240],.68*glow(.31,.39,.28,.7,.7))
blend([255,241,191],.86*glow(.6,.52,.23,.51,.68))
for i in range(32):
    q=p-i*.010*(1.0-.68*z)-.055*np.sin(i/15+x*2)
    blend([223,255,249],(.22+.1*np.cos(i*.52))*np.exp(-(q/.0024)**2)*(1-z*.42))
q=.67*y-.3*x+.25*np.cos(3*x+1.1*y)-.29*z
blend([247,254,242],np.exp(-np.abs(q)*13)*.48)
blend([255,255,255],np.exp(-(q/.005)**2)*.67)
# Fresnel reflections, an edge caustic and a high softbox.
edge=gradient(np.sin(a*3+.2),(-1,'1f849a'),(-.54,'5fcbbb'),(.18,'bcffee'),(.66,'ffffe4'),(1,'ffe3a5'))
blend(edge,np.exp(-((r-.94)/.051)**2)*.9)
blend([244,255,250],np.exp(-((r-.983)/.011)**2)*.95)
blend([13,123,125],np.exp(-((r-.998)/.007)**2)*.55)
blend([255,255,254],glow(-.46,-.68,.43,.12,-.59)*.95)
blend([255,255,254],glow(-.56,-.64,.18,.052,-.72)*.99)
blend([254,255,250],glow(.0,.81,.51,.045,.005)*.62)
blend([255,255,255],glow(.83,-.15,.045,.28,.19)*.82)
img+=np.random.default_rng(387).normal(0,1.9,(size,size,1))
alpha=np.clip((1-r)*500,0,1)
orb=Image.fromarray(np.clip(np.dstack((img,255*alpha)),0,255).astype(np.uint8))
mark=orb.resize((600,600),Image.Resampling.LANCZOS)
mark.save('web/orb.png',optimize=True)
mark.save('site/public/orb.png',optimize=True)
mark.save('site/public/orb.webp',quality=93,method=6)
bg=Image.new('RGBA',(1024,1024))
ImageDraw.Draw(bg).rounded_rectangle((96,96,928,928),185,fill='#F7FBF9',outline='#CEDCDA',width=6)
bg.alpha_composite(orb.resize((742,742),Image.Resampling.LANCZOS),(141,141))
bg.save('web/luma.icns')
Path('tmp').mkdir(exist_ok=True)
orb.resize((288,288),Image.Resampling.LANCZOS).save('tmp/mark.png')
