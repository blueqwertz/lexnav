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


# --- Version mit echtem Ausschnitt (Maske) – für transparente/farbige Untergründe ---------
SPEC = dict(rx=180, ry=108, w=88, skew=18, spacing=1.9, gap_ang=60, gap_w=50)
SPEC_SMALL = dict(SPEC, gap_w=64)  # ≤ 32 px: breiterer Schnitt, sonst läuft er zu


def bbox(spec=None, samples=360):
    """Umriss der Bildmarke im 1080er-Ursprungsraster (inkl. halber Strichstärke)."""
    spec = spec or SPEC
    rx, ry, w = spec["rx"], spec["ry"], spec["w"]
    T = math.tan(math.radians(-spec["skew"]))
    d = spec["spacing"] * ry
    xs, ys = [], []
    for oy in (540 - d, 540, 540 + d):
        for i in range(samples):
            a = 2 * math.pi * i / samples
            for rr in (1.0,):
                x = 540 + (rx + w / 2) * math.cos(a)
                y = oy + (ry + w / 2) * math.sin(a)
                xs.append(x + T * (y - 540)); ys.append(y)
    return min(xs), min(ys), max(xs), max(ys)


def mark_svg(ink, accent=None, tf="", spec=None, uid="m"):
    """§-Bildmarke als SVG-Gruppe. Der Schrägstrich ist ein echter Ausschnitt (Maske);
    accent färbt einen schmaleren Strich in die Lücke (None = einfarbig)."""
    spec = spec or SPEC
    paths, w, (x1, y1, x2, y2), gw = make(**spec)
    line = f'x1="{x1:.1f}" y1="{y1:.1f}" x2="{x2:.1f}" y2="{y2:.1f}"'
    s = (f'<g transform="{tf}"><defs><mask id="{uid}" maskUnits="userSpaceOnUse" '
         f'x="-1000" y="-1000" width="3080" height="3080">'
         f'<rect x="-1000" y="-1000" width="3080" height="3080" fill="#fff"/>'
         f'<line {line} stroke="#000" stroke-width="{gw}"/></mask></defs>'
         f'<g mask="url(#{uid})" fill="none" stroke="{ink}" stroke-width="{w}">'
         + "".join(f'<path d="{p}"/>' for p in paths) + '</g>')
    if accent:
        s += f'<line {line} stroke="{accent}" stroke-width="{gw * 0.6:.1f}"/>'
    return s + '</g>'
