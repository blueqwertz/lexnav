import math
def make(rx=170,ry=110,w=80,skew=16,gap_ang=62,gap_w=40,spacing=2.0,open_top=22,open_bot=202,cx=540,cy=540,gap_len=None):
    T=math.tan(math.radians(-skew))
    def sk(p): return (p[0]+T*(p[1]-cy), p[1])
    def P(ox,oy,a): a=math.radians(a); return (ox+rx*math.cos(a), oy+ry*math.sin(a))
    def D(a): a=math.radians(a); return (-rx*math.sin(a), ry*math.cos(a))  # derivative
    def arc(ox,oy,a0,a1,close=False):
        n=max(1,math.ceil(abs(a1-a0)/90)); out=["M%.1f %.1f"%sk(P(ox,oy,a0))]
        for i in range(n):
            s=a0+(a1-a0)*i/n; e=a0+(a1-a0)*(i+1)/n; k=4/3*math.tan(math.radians(e-s)/4)
            ps,pe,ds,de=P(ox,oy,s),P(ox,oy,e),D(s),D(e)
            c1=(ps[0]+k*ds[0],ps[1]+k*ds[1]); c2=(pe[0]-k*de[0],pe[1]-k*de[1])
            out.append("C%.1f %.1f %.1f %.1f %.1f %.1f"%(*sk(c1),*sk(c2),*sk(pe)))
        return " ".join(out)+(" Z" if close else "")
    d=spacing*ry
    paths=[arc(cx,cy-d,open_top,-270),arc(cx,cy,-90,270,True),arc(cx,cy+d,-90,open_bot)]
    a=math.radians(gap_ang); L=(gap_len or (2*ry+w+60))/2/math.sin(a)
    slash=(cx-math.cos(a)*L, cy+math.sin(a)*L, cx+math.cos(a)*L, cy-math.sin(a)*L)
    return paths,w,slash,gap_w
def group(spec,ink,cut,accent=None,tf=""):
    paths,w,(x1,y1,x2,y2),gw=spec
    s=f'<g transform="{tf}"><g fill="none" stroke="{ink}" stroke-width="{w}">'+"".join(f'<path d="{p}"/>' for p in paths)+'</g>'
    s+=f'<line x1="{x1:.1f}" y1="{y1:.1f}" x2="{x2:.1f}" y2="{y2:.1f}" stroke="{cut}" stroke-width="{gw}"/>'
    if accent: s+=f'<line x1="{x1:.1f}" y1="{y1:.1f}" x2="{x2:.1f}" y2="{y2:.1f}" stroke="{accent}" stroke-width="{gw*0.6:.1f}"/>'
    return s+'</g>'
