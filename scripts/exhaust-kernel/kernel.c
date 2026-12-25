// Rechenkern des Auspuff-Simulators: eindimensionale Gasdynamik eines Vierzylinder-Saugers.
// Vier Rechnungen laufen gleichzeitig (eine je SIMD-Spur), einfache Genauigkeit.
// Bauen: siehe build.sh. Alle Eingaben in SI-Einheiten, Nockenwinkel in Grad, Hub in mm.
#ifndef LN
#define LN 4
#endif
typedef float f __attribute__((ext_vector_type(LN)));
typedef int mi __attribute__((ext_vector_type(LN)));
#ifdef __wasm__
#define EXP(n) __attribute__((export_name(#n)))
void*memset(void*p,int c,unsigned long n){char*q=p;while(n--)*q++=c;return p;}
void*memcpy(void*d,const void*s,unsigned long n){char*a=d;const char*b=s;while(n--)*a++=*b++;return d;}
#else
#define EXP(n)
#include <string.h>
#endif
#define IN static inline __attribute__((always_inline))
IN f sel(mi c,f a,f b){return (f)(((mi)a&c)|((mi)b&~c));}
#ifdef __wasm__
IN f mx(f a,f b){return (f)__builtin_wasm_pmax_f32x4(b,a);} IN f mn(f a,f b){return (f)__builtin_wasm_pmin_f32x4(b,a);}
IN int any(mi m){return __builtin_wasm_any_true_v128(m);}
#else
IN f mx(f a,f b){return sel(a>b,a,b);} IN f mn(f a,f b){return sel(a<b,a,b);}
IN int any(mi m){int r=0;for(int l=0;l<LN;l++)r|=m[l];return r;}
#endif
IN f ab(f a){return (f)((mi)a&0x7fffffff);} IN f sq(f a){return __builtin_elementwise_sqrt(a);}
IN f lg(f x){mi i=(mi)x;mi e=((i>>23)&255)-126;f m=(f)((i&0x7fffff)|0x3f000000);mi k=m<0.707106781f;e+=k;m=m+sel(k,m,(f)0.f)-1.f;f z=m*m;
 f y=((((((((7.0376836292E-2f*m-1.1514610310E-1f)*m+1.1676998740E-1f)*m-1.2420140846E-1f)*m+1.4249322787E-1f)*m-1.6668057665E-1f)*m+2.0000714765E-1f)*m-2.4999993993E-1f)*m+3.3333331174E-1f)*m*z;
 f E=__builtin_convertvector(e,f);y+=-2.12194440e-4f*E-.5f*z;return m+y+0.693359375f*E;}
IN f ex(f x){x=mx(mn(x,(f)88.f),(f)-87.f);f t=x*1.44269504088896341f;mi n=__builtin_convertvector(t+sel(t>=0.f,(f).5f,(f)-.5f),mi);f k=__builtin_convertvector(n,f);x-=k*0.693359375f;x+=k*2.12194440e-4f;f z=x*x;
 f y=(((((1.9875691500E-4f*x+1.3981999507E-3f)*x+8.3334519073E-3f)*x+4.1665795894E-2f)*x+1.6666665459E-1f)*x+5.0000001201E-1f)*z+x+1.f;return y*(f)((n+127)<<23);}
IN f pw(f a,f b){return ex(b*lg(a));}
IN f cosd(f d){f t=d*(1.f/360.f);mi n=__builtin_convertvector(t+sel(t>=0.f,(f).5f,(f)-.5f),mi);t-=__builtin_convertvector(n,f);t=ab(t);f sg=sel(t>.25f,(f)-1.f,(f)1.f);t=sel(t>.25f,.5f-t,t);f x=t*6.283185307179586f,z=x*x;
 return sg*(1.f+z*(-.5f+z*(4.16666667e-2f+z*(-1.38888889e-3f+z*(2.48015873e-5f+z*(-2.7557319e-7f+z*2.0876757e-9f))))));}
#define R 287.f
#define PI 3.14159265358979f
#ifndef MT
#define MT 2
#endif
#define NP 16
#ifndef NC
#define NC 260
#endif
#define GI 1.395f
#define GE 1.33f
// ---- Eingaben (Spur-weise)
#define PARS X(rpm,6000)X(Ta,303)X(pa,101325)X(Kin,.4)X(pin,.985)X(fm,1)X(bore,.0934)X(str,.084)X(rod,.144)X(CR,10.5)X(Lin,.34)X(din,.046)X(db,.055)X(dpt,.041)X(flow,1)X(etc,.98)\
 X(L1,.2)X(L2,.115)X(L3,.215)X(L4,.32)X(K1,.57)X(K2,.30)X(K3,.32)X(K4,.35)X(ang,33)X(dp,.046)X(ds,.046)X(dh,.057)X(dq,0)X(dn,0)X(dr,.057)X(Ls14,.15)X(Ls23,.21)X(Lx,.5)X(dc,.077)X(L80,.73)X(Lr,1.65)X(Ltot,3.4)\
 X(neck,1.49e-3)X(fla,1.90e-3)X(pout,1.35e-3)X(Lport,.095)X(mode,5)X(Aw,25e-4)X(tau,.0006)X(dvi,.038)X(dve,.032)X(nvi,2)X(nve,2)X(hi,10.7)X(he,10.7)X(di,232)X(de,232)X(ci,112)X(ce,112)X(Vp,0)X(Ld,.6)X(Dd,.12)X(Kd,1.5)X(sv1,2.6)X(sv2,3.3)\
 X(cam,1)X(d01i,257)X(d01e,257)X(tdci,1.55)X(tdce,1.5)X(hw,1)X(bd,1)X(rk,1)X(kw,0)X(kh,1.6)X(pf,1)X(pl,.98)X(fe,1)X(mq,0)X(tw,1)X(tx,0)X(ht,1)X(rd,0)X(re,0)X(kk,0)X(sm,.2)
enum{
#define X(n,d) p_##n,
PARS
#undef X
NPAR};
static float par[NPAR][LN],std_[NPAR]={
#define X(n,d) d,
PARS
#undef X
};
#define S(n) par[p_##n][l]
static f vec(int k){f v;for(int l=0;l<LN;l++)v[l]=par[k][l];return v;}
#define VC(n) vec(p_##n)
static float dxi=.014f,dx0=.014f,dxr=.018f,cfl=.65f;static int ncmax=12,ncmin=4;static float tol=.0015f;
typedef struct{int n,t[2],id[2],hs,tk,kl;f sm;float g;f cs[2];f idx,Tw,frk,Te;f A[NC+1],dA[NC],iV[NC],dhy[NC],al[NC];f U[4][NC],W[4][NC],cc[NC],ir[NC];f cfr[NC],cht[NC],sv[NC],ps[NC],fx[NC],rx[NC];f xs[2];f per[NC];}Pipe;
typedef struct{f V,U[4],Ao,As;}Junc;typedef struct{f m,T,Yb,V,mtr,ig,W,Wp,hc,du,sh,ee;}Cyl;
static Pipe P[NP];static int np,nj,mode;static Junc J[4];static Cyl C[4];static float liftI[LN][7201],liftE[LN][7201];static const float offs[4]={0,540,180,360};
static f th,ppl,mdu;static int bereit;
EXP(npar) int npar(void){return NPAR;} EXP(std) double stdp(int i){return std_[i];}
EXP(set) void set_(int i,int l,double x){par[i][l]=x;}
EXP(netz) void netz_(double i,double a,double b,double c,int n0,int n1,double t){dxi=i;dx0=a;dxr=b;cfl=c;ncmin=n0;ncmax=n1;tol=t;}
// ---- skalare Helfer nur fuer den Aufbau
static float s1(float x){f v=x;return sq(v)[0];} static float pw1(float a,float b){return a<=0?0:pw((f)a,(f)b)[0];} static float fa(float x){return x<0?-x:x;}
static float fl(float a,float b){return a<b?a:b;} static float fg(float a,float b){return a>b?a:b;}
static float ko(float d){return PI*d*d/4;} static float cs1(float g){return cosd((f)g)[0];}
static float area(int typ,float x,float L,int l,int k){
 if(typ==0){float b=S(db),t=S(din),o=S(dpt),d;if(o<=0){d=b+(t-b)*fl(1,fg(0,x/.12f));}else if(x<.05f){float q=1-x/.05f;d=t+(b-t)*q*q;}else if(x<L-.17f)d=t;else if(x<L-.08f)d=t+(o-t)*(x-L+.17f)/.09f;else d=o;return ko(d);}
 if(typ==1){float Ap=ko(S(dp)),X=x-S(Lport);if(X<0)return S(pout)+(S(fla)-S(pout))*x/S(Lport);if(X<.014f)return S(fla)+(S(neck)-S(fla))*X/.014f;if(X<.032f)return S(neck);if(X<.05f)return S(neck)+(Ap-S(neck))*(X-.032f)/.018f;return Ap;}
 float Ls=k?S(Ls23):S(Ls14);
 if(typ==2){float t=(x-Ls+.004f)/.008f;t=t<0?0:t>1?1:t;float d=S(ds)+(S(dh)-S(ds))*t,q=(x-(L-.06f))/.02f;q=q<0?0:q>1?1:q;d+=(S(dq)-d)*q;return ko(d);}
 if(typ==3)return ko(S(dc));
 if(typ==4){float L1=S(Ltot)-S(Lx)-S(Lr);float t=(x-L1+.01f)/.02f;t=t<0?0:t>1?1:t;float d=S(dn)+(S(dr)-S(dn))*t,q=(x-.05f)/.02f;q=q<0?0:q>1?1:q;d=S(dq)+(d-S(dq))*q;return ko(d);}
 return ko(S(dr));}
static int rohr(int typ,const float*L,int k,float g,const float*K,float Tw,float dx){Pipe*p=&P[np];memset(p,0,sizeof*p);float Lm=0;for(int l=0;l<LN;l++)Lm=fg(Lm,L[l]);int n=(int)(Lm/dx+.5f);n=n<3?3:n>NC?NC:n;p->n=n;p->g=g;p->tk=1;p->kl=typ==0?1:typ>=3?2:0;
 for(int l=0;l<LN;l++){float d=L[l]/n;p->idx[l]=1/d;p->Tw[l]=Tw;p->frk[l]=K[l]/L[l];for(int i=0;i<=n;i++)p->A[i][l]=area(typ,i*d,L[l],l,k);
  for(int i=0;i<n;i++){float a=0;for(int m=0;m<16;m++)a+=area(typ,(i+(m+.5f)/16)*d,L[l],l,k)/16;p->dA[i][l]=p->A[i+1][l]-p->A[i][l];p->iV[i][l]=1/(a*d);p->al[i][l]=p->dA[i][l]/a;p->dhy[i][l]=s1(4*a/PI);
   float r=S(pa)/(R*(g>1.36f?S(Ta):850)),pp=S(pa);p->U[0][i][l]=r;p->U[1][i][l]=0;p->U[2][i][l]=pp/(g-1);p->U[3][i][l]=g>1.36f?0:r;}
  p->xs[0][l]=p->xs[1][l]=S(pa);}
 return np++;}
// Nocke: Verlauf eines Motorsportprofils, auf Hub und Steuerzeit bei 1 mm gebracht; oder angenaeherte Serienform
static void nocke(float*o,float cen,float H,float D1,const float*X,const float*Y,int aus){float m[7],h[7],d[7];const int n=7;for(int i=0;i<n-1;i++){h[i]=X[i+1]-X[i];d[i]=(Y[i+1]-Y[i])/h[i];}m[0]=m[n-1]=0;for(int i=1;i<n-1;i++){float w1=2*h[i]+h[i-1],w2=h[i]+2*h[i-1];m[i]=(w1+w2)/(w1/d[i-1]+w2/d[i]);}
 #define HB(x,y) {float a_=fa(x);y=0;if(a_<X[n-1]){int k=0;while(a_>X[k+1])k++;float t=(a_-X[k])/h[k];y=(2*t*t*t-3*t*t+1)*Y[k]+(t*t*t-2*t*t+t)*h[k]*m[k]+(-2*t*t*t+3*t*t)*Y[k+1]+(t*t*t-t*t)*h[k]*m[k+1];}}
 float hf=H/Y[0],lo=0,hi=X[n-1],y;for(int i=0;i<40;i++){float x=.5f*(lo+hi);HB(x,y);if(y*hf>1)lo=x;else hi=x;}float sx=lo/(D1/2);
 for(int i=0;i<=7200;i++){float t=i*.1f-360-(aus?-cen:cen);while(t>360)t-=720;while(t<-360)t+=720;HB(t*sx,y);o[i]=1e-3f*fg(0,y*hf);}}
static const float Xi[]={0,40,74,106,128,149.5f,165},Yi[]={13.05f,11.72f,8.30f,4.10f,1.0f,.1f,0},Xe[]={0,40,74,106,125.5f,146,162},Ye[]={12.25f,11.05f,7.85f,3.55f,1.0f,.1f,0};
EXP(aufbau) void aufbau(void){np=0;mode=(int)par[p_mode][0];float L[LN],K[LN];
 for(int l=0;l<LN;l++){if(S(dh)<=0)S(dh)=S(ds);if(S(dn)<=0)S(dn)=S(dh);if(S(dq)<=0)S(dq)=S(dh);int gl=0;for(int k=0;k<l;k++){int e=1;int q[]={p_hi,p_he,p_di,p_de,p_ci,p_ce};for(int j=0;j<6;j++)e&=par[q[j]][k]==par[q[j]][l];if(e){memcpy(liftI[l],liftI[k],sizeof liftI[0]);memcpy(liftE[l],liftE[k],sizeof liftE[0]);gl=1;break;}}
  if(!gl){nocke(liftI[l],S(ci),S(hi),S(di),Xi,Yi,0);nocke(liftE[l],S(ce),S(he),S(de),Xe,Ye,1);}}
 for(int l=0;l<LN;l++){L[l]=S(Lin);K[l]=S(Kin);}for(int i=0;i<4;i++){int s=rohr(0,L,0,GI,K,340,dxi);P[s].t[0]=2;P[s].t[1]=0;P[s].id[1]=i;for(int l=0;l<LN;l++){float d=1/P[s].idx[l];int c=(int)((S(Lin)-.175f)/d);c=c<0?0:c>=P[s].n?P[s].n-1:c;P[s].fx[c][l]=P[s].rx[c][l]=S(kw)/d;}}
 static const int pr[4]={0,1,1,0};
 for(int i=0;i<4;i++){for(int l=0;l<LN;l++){L[l]=S(Lport)+par[p_L1+i][l];K[l]=par[p_K1+i][l];}int s=rohr(1,L,0,GE,K,720,dx0);P[s].t[0]=1;P[s].id[0]=i;P[s].t[1]=3;P[s].id[1]=pr[i];for(int l=0;l<LN;l++)P[s].cs[1][l]=cs1(S(ang));}
 for(int k=0;k<2;k++){for(int l=0;l<LN;l++){float As=ko(S(ds)),Ap=ko(S(dp));J[k].Ao[l]=As;J[k].As[l]=2*Ap*cs1(S(ang));J[k].V[l]=(2*Ap+As)*.5f*.045f;L[l]=(k?S(Ls23):S(Ls14))+S(Lx);K[l]=.25f;}
  int s=rohr(2,L,k,GE,K,650,dx0);Pipe*p=&P[s];p->t[0]=3;p->id[0]=k;p->cs[0]=1.f;p->t[1]=3;p->id[1]=mode==5?2+k:2;for(int l=0;l<LN;l++){p->cs[1][l]=mode==5?1:cs1(mode==0?12:15);
   float ds=S(ds),dh=S(dh);if(dh>ds+1e-6f){float Ls=k?S(Ls23):S(Ls14),d=1/p->idx[l],x0=Ls-.004f,be=ds*ds/dh/dh,Kf=(1-be)*(1-be),Kr=fl(.5f,.8f)*(1-be),SS=0;for(int i=0;i<p->n;i++){float a=fg(i*d,x0),b=fl((i+1)*d,x0+.008f);if(b>a)SS+=b-a;}
    for(int i=0;i<p->n;i++){float a=fg(i*d,x0),b=fl((i+1)*d,x0+.008f);if(b>a&&SS>0){float q=1/(p->iV[i][l]*d)/ko(ds);p->fx[i][l]=Kf*q*q*(b-a)/SS/d;p->rx[i][l]=Kr*q*q*(b-a)/SS/d;}}}}}
 if(mode==0){nj=4;for(int l=0;l<LN;l++){float Ah=ko(S(dh)),Ac=ko(S(dc)),Ar=ko(S(dr)),c=cs1(12);J[2].Ao[l]=Ac;J[2].As[l]=2*Ah*c;J[2].V[l]=(2*Ah+Ac)*.5f*.06f;J[3].Ao[l]=2*Ar*c;J[3].As[l]=Ac;J[3].V[l]=(2*Ar+Ac)*.5f*.06f;L[l]=S(L80);K[l]=.15f;}
  int s=rohr(3,L,0,GE,K,580,dxr);P[s].t[0]=3;P[s].id[0]=2;P[s].t[1]=3;P[s].id[1]=3;P[s].cs[0]=P[s].cs[1]=1.f;for(int k=0;k<2;k++){for(int l=0;l<LN;l++){L[l]=S(Lr);K[l]=S(kh);}s=rohr(5,L,k,GE,K,540,dxr);P[s].t[0]=3;P[s].id[0]=3;P[s].cs[0]=1.f;P[s].t[1]=2;}}
 else{nj=mode==5?4:3;for(int l=0;l<LN;l++){float Ah=ko(S(dq));if(mode==5)for(int k=2;k<4;k++){J[k].Ao[l]=J[k].As[l]=Ah;J[k].V[l]=Ah*.09f;}else{J[2].Ao[l]=2*Ah;J[2].As[l]=2*Ah*cs1(15);J[2].V[l]=2*Ah*.09f;}L[l]=S(Ltot)-S(Lx);K[l]=S(kh);}
  for(int k=0;k<2;k++){int s=rohr(4,L,k,GE,K,560,dxr);P[s].t[0]=3;P[s].id[0]=mode==5?2+k:2;P[s].cs[0]=1.f;P[s].t[1]=2;}}
 for(int k=np-2;k<np;k++){Pipe*p=&P[k];p->hs=1;for(int l=0;l<LN;l++){float d=1/p->idx[l],Lg=p->n*d;for(int i=0;i<p->n;i++){float x=(i+.5f)*d-(Lg-S(Lr));p->ps[i][l]=S(pa);p->sv[i][l]=(x>S(sm)&&x<S(sm)+.45f)?S(sv1):(x>S(Lr)-1.f&&x<S(Lr)-.45f)?S(sv2):0;p->per[i][l]=p->sv[i][l]>0?S(pf):0;}}}
 for(int k=0;k<nj;k++)for(int l=0;l<LN;l++){float r=S(pa)/(R*850);J[k].U[0][l]=r;J[k].U[1][l]=0;J[k].U[2][l]=S(pa)/(GE-1);J[k].U[3][l]=r;}
 th=0.f;ppl=VC(pa);mdu=0.f;bereit=0;memset(C,0,sizeof C);}
IN void hllc(const f*L,const f*Q,f cl,f cr,f g1i,f*F){f sl=mn(L[1]-cl,Q[1]-cr),sr=mx(L[1]+cl,Q[1]+cr);f a=L[0]*(sl-L[1]),b=Q[0]*(sr-Q[1]);
 f sm=(Q[2]-L[2]+a*L[1]-b*Q[1])/(a-b);mi z=sm>=0.f;f r=sel(z,L[0],Q[0]),u=sel(z,L[1],Q[1]),p=sel(z,L[2],Q[2]),y=sel(z,L[3],Q[3]),s=sel(z,sl,sr);f E=p*g1i+.5f*r*u*u;f su=s-u,q=1.f/(s-sm);
 mi st=(z&(sl<0.f))|(~z&(sr>0.f));f ps=p+r*su*(sm-u),rs=r*su*q,Es=(su*E-p*u+ps*sm)*q;r=sel(st,rs,r);u=sel(st,sm,u);p=sel(st,ps,p);E=sel(st,Es,E);
 F[0]=r*u;F[1]=F[0]*u+p;F[2]=u*(E+p);F[3]=F[0]*y;}
IN f psi(f p0,f T0,f p1,float g){float rc=g>1.36f?.52847f:.54035f;f r=mn(mx(p1/p0,(f)rc),(f)1.f);f l=lg(r);f a=ex(l*(2.f/g)),b=a*ex(l*((g-1)/g));return p0/sq(R*T0)*sq(mx((f)0.f,(2*g/(g-1))*(a-b)));}
typedef struct{f G,m,u,T;mi o;}Ev;
IN Ev bw(f x,const f*w,f Z,f c98,float g,f A,f Ae,f p0,f T0){Ev e;f u=mn(w[1]-(x-w[2])/Z,c98);e.u=u;e.o=u>=0.f;float cp=g*R/(g-1);
 f To=x/(w[0]*R)*ex(lg(x/w[2])*(-1.f/g));f h=1.f+(g-1)/2*u*u/(g*R*To);f pt=x*ex(lg(h)*(g/(g-1)));f Ti=mx((f)100.f,T0-u*u*(.5f/cp));e.T=sel(e.o,To,Ti);f pu=sel(e.o,pt,p0),pd=sel(e.o,p0,x),Tu=sel(e.o,To*h,T0);
 f mv=Ae*psi(pu,Tu,pd,g);mv=sel(pu>pd,mv,(f)0.f);e.m=x/(R*e.T)*u*A;e.G=e.m-sel(e.o,mv,-mv);return e;}
#ifndef TOLX
#define TOLX 5e-5f
#endif
static void ende(const f*w,float g,f A,f Ae,f p0,f T0,f Y0,f*xs,f*F){f c=sq(g*w[2]/w[0]),Z=w[0]*c;mi zu=Ae<1e-9f;f Ax=sel(zu,(f)1e-9f,Ae);
 f lo=w[2]*.2f,hi=w[2]*4.f+p0;f x=mn(mx(*xs,lo*1.01f),hi*.99f),c98=c*.98f;Ev e=bw(x,w,Z,c98,g,A,Ax,p0,T0);mi po=e.G>0.f;lo=sel(po,x,lo);hi=sel(po,hi,x);f xa=x,Ga=e.G;x=x+e.G*c/A*.6f;x=sel((x>lo)&(x<hi),x,.5f*(lo+hi));
 f xe=x;for(int it=0;it<16;it++){e=bw(x,w,Z,c98,g,A,Ax,p0,T0);xe=x;po=e.G>0.f;lo=sel(po,x,lo);hi=sel(po,hi,x);f d=e.G-Ga;f xn=x-e.G*(x-xa)/sel(ab(d)<1e-12f,(f)1e-12f,d);mi ok=(xn>=lo)&(xn<=hi)&(xn==xn);xn=sel(ok,xn,.5f*(lo+hi));xa=x;Ga=e.G;mi off=(ab(xn-x)>x*TOLX)&(hi-lo>x*TOLX)&~zu;x=xn;if(!any(off))break;}
 *xs=x;x=xe;f md=e.m/A;float cp=g*R/(g-1);f xc=mx((f)1e3f,w[2]+Z*w[1]);F[0]=sel(zu,(f)0.f,md);F[1]=sel(zu,xc,x+md*e.u);F[2]=sel(zu,(f)0.f,sel(e.o,md*(cp*e.T+e.u*e.u*.5f),md*cp*T0));F[3]=F[0]*sel(e.o,w[3],Y0);}
static const float cft[]={0,.155f,.315f,.445f,.545f,.61f,.645f,.665f,.675f,.675f};
static f out_[12];EXP(out) double outf(int k,int l){return out_[k][l];}
static long schritte;static long zellen;EXP(schritt) double schrittz(void){return (double)schritte;}
IN f volc(f t,f a,f rod,f Ab,f V0){f c=cosd(t);return V0+Ab*(a*(1.f-c)+rod-sq(rod*rod-a*a*(1.f-c*c)));}
#ifdef VLEER
#define VL(a,b) ({f a_=(a),b_=(b),m_=a_*b_;sel(m_>0.f,2.f*m_/(a_+b_),(f)0.f);})
#else
IN f mc_(f a,f b){f m=mn(mn(2.f*ab(a),2.f*ab(b)),.5f*ab(a+b));mi sg=(mi)a&(int)0x80000000;f v=(f)((mi)m|sg);return (f)((mi)v&~(((mi)a^(mi)b)>>31));}
#define VL(a,b) mc_(a,b)
#endif
EXP(lauf) int lauf(void){
 f rpm=VC(rpm),bore=VC(bore),str=VC(str),a=str*.5f,rod=VC(rod),pa=VC(pa),Ta=VC(Ta),pin=VC(pin),flow=VC(flow),etc=VC(etc),Aw=VC(Aw),dvi=VC(dvi),dve=VC(dve),nvi=VC(nvi),nve=VC(nve),Vp=VC(Vp);
 f Abo=PI*bore*bore/4.f,Vd=Abo*str,V0=Vd/(VC(CR)-1.f),sp=2.f*str*rpm/60.f,dur=(52.f+6.f*(rpm-3000.f)/4000.f)*VC(bd),st=720.f-24.f-sel(rpm>5000.f,(f)2.f,(f)0.f),s0=st-720.f-.487f*dur*(1.f-1.f/VC(bd)),bo2=pw(bore,(f)-.2f),taui=1.f/VC(tau);int box=any(Vp>0.f);f hwf=VC(hw),rkf=VC(rk),rdf=VC(rd),ref=VC(re),kkf=VC(kk),mrf=pa*Vd/(R*298.f),crf=VC(CR)*(1.f/12.5f);{f q=VC(tw)*pw(rpm*(1.f/7000.f),VC(tx));for(int k=0;k<np;k++)P[k].Te=P[k].g>1.36f?P[k].Tw:300.f+(P[k].Tw-300.f)*q;}f htf=VC(ht);
 f c0i=nvi*PI*dvi*dvi/4.f*flow,c0e=nve*PI*dve*dve/4.f*flow*.97f;
 if(!bereit){for(int i=0;i<4;i++){f V=volc((f)offs[i],a,rod,Abo,V0);C[i].m=pa*V/(R*350.f);C[i].T=350.f;C[i].V=V;}bereit=1;}
 for(int i=0;i<4;i++){C[i].W=C[i].Wp=0.f;}
 // Umlauf beginnt neu bei der laufenden Kurbelstellung
 f win=0.f;float hist[LN][24]={{0}},hp[LN][24]={{0}},hr[LN][24]={{0}},hm[LN][24]={{0}},hz[4][LN][24]={{{0}}};int cyc[LN]={0};
 static f WL[4][NC],WR[4][NC],Fl[4][NC+1];int zae=0,takt=0,nt=1;f pja=0.f,pjt=0.f,pjm=0.f;long lokal=0;f dt1=0.f;
 for(;;){schritte++;if(++lokal>160000)return 2;f dti=0.f;
  int neu=takt==0;for(int k=0;k<np;k++){Pipe*p=&P[k];if(!neu&&p->tk>1)continue;f sm=0.f;const float g=p->g;for(int i=0;i<p->n;i++){f r=p->U[0][i],ir=1.f/r,u=p->U[1][i]*ir,pp=mx((f)2e3f,(g-1)*(p->U[2][i]-.5f*p->U[1][i]*u));p->W[0][i]=r;p->W[1][i]=u;p->W[2][i]=pp;p->W[3][i]=p->U[3][i]*ir;f c=sq(g*pp*ir);p->cc[i]=c;p->ir[i]=ir;sm=mx(sm,ab(u)+c);}p->sm=sm*p->idx;}
  if(neu){f sk[3];for(int c=0;c<3;c++)sk[c]=1.f;for(int k=0;k<np;k++)sk[P[k].kl]=mx(sk[P[k].kl],P[k].sm);dti=sk[0];int tk[3]={1,1,1};nt=1;
    for(int c=1;c<3;c++){f q=sk[c]*2.f/sk[0];float m=0;for(int l=0;l<LN;l++)m=fg(m,q[l]);if(MT>1&&m<1.12f){tk[c]=2;nt=2;}dti=mx(dti,sk[c]*(float)tk[c]);}
    for(int k=0;k<np;k++)P[k].tk=tk[P[k].kl];dt1=mn((f)1e-4f,cfl/dti);}
  if(++takt>=nt)takt=0;f dt=dt1,dth=6.f*rpm*dt;f JW[4][4],JC[4],JF[4][4],cdm[4],cde[4],cdb[4];f mrun=0.f;for(int k=0;k<4;k++){cdm[k]=cde[k]=cdb[k]=0.f;for(int q=0;q<4;q++)JF[k][q]=0.f;}
  for(int k=0;k<nj;k++){f*U=J[k].U;JW[k][0]=U[0];JW[k][1]=U[1]/U[0];JW[k][2]=mx((f)2e3f,(GE-1)*(U[2]-.5f*U[1]*JW[k][1]));JW[k][3]=U[3]/U[0];JC[k]=sq(GE*JW[k][2]/JW[k][0]);}
  const f dtk=dt,dtl=dt*2.f;for(int k=0;k<np;k++){Pipe*p=&P[k];if(!neu&&p->tk>1)continue;const f dt=p->tk>1?dtl:dtk;const float tk=p->tk;int n=p->n;const float g=p->g;f h=.5f*dt*p->idx;f(*W)[NC]=p->W;f dl[4];for(int q=0;q<4;q++)dl[q]=0.f;
   for(int i=0;i<n;i++){f s[4],dr[4];if(i<n-1)for(int q=0;q<4;q++)dr[q]=W[q][i+1]-W[q][i];if(i==0||i==n-1){
#ifndef RAND
#define RAND 60
#endif
 if((RAND>>(p->kl*2+(i?1:0)))&1)for(int q=0;q<4;q++)s[q]=i?VL(dl[q],W[q][n-2]-W[q][n-3]):VL(dr[q],W[q][2]-W[q][1]);else
 for(int q=0;q<4;q++)s[q]=0.f;

 }else for(int q=0;q<4;q++)s[q]=VL(dl[q],dr[q]);for(int q=0;q<4;q++)dl[q]=dr[q];
    f r=W[0][i],u=W[1][i],pp=W[2][i],y=W[3][i],ua=u*p->al[i],d0=-h*(u*s[0]+r*(s[1]+ua)),d1=-h*(u*s[1]+s[2]*p->ir[i]),d2=-h*(u*s[2]+g*pp*(s[1]+ua)),d3=-h*u*s[3];
    WL[0][i]=r-.5f*s[0]+d0;WR[0][i]=r+.5f*s[0]+d0;WL[1][i]=u-.5f*s[1]+d1;WR[1][i]=u+.5f*s[1]+d1;WL[2][i]=pp-.5f*s[2]+d2;WR[2][i]=pp+.5f*s[2]+d2;WL[3][i]=y-.5f*s[3]+d3;WR[3][i]=y+.5f*s[3]+d3;}
   for(int i=1;i<n;i++){f L[4]={WR[0][i-1],WR[1][i-1],WR[2][i-1],WR[3][i-1]},Q[4]={WL[0][i],WL[1][i],WL[2][i],WL[3][i]},F[4];hllc(L,Q,p->cc[i-1],p->cc[i],(f)(1.f/(g-1)),F);for(int q=0;q<4;q++)Fl[q][i]=F[q];}
   for(int e=0;e<2;e++){int j=e?n-1:0;f(*Q)[NC]=e?WR:WL;f w[4]={Q[0][j],Q[1][j],Q[2][j],Q[3][j]},c0=p->cc[j],w0_=W[0][j],w1_=W[1][j],w2_=W[2][j];w[0]=mx(mn(w[0],1.6f*w0_),.6f*w0_);w[2]=mx(mn(w[2],1.8f*w2_),.5f*w2_);w[1]=mx(mn(w[1],w1_+.35f*c0),w1_-.35f*c0);f A=e?p->A[n]:p->A[0],G[4];int o=e?n:0,id=p->id[e];
    if(p->t[e]==3){f cs=p->cs[e],wj[4]={JW[id][0],JW[id][1]*cs,JW[id][2],JW[id][3]};f gi=(f)(1.f/(g-1));if(e)hllc(w,wj,p->cc[j],JC[id],gi,G);else hllc(wj,w,JC[id],p->cc[j],gi,G);f s2=e?A*tk:-A*tk;for(int q=0;q<4;q++)Fl[q][o]=G[q];JF[id][0]+=s2*G[0];JF[id][1]+=s2*G[1]*(e?cs:(f)1.f);JF[id][2]+=s2*G[2];JF[id][3]+=s2*G[3];continue;}
    float sg=e?1:-1;w[1]*=sg;
    if(p->t[e]==2){int ein=g>1.36f;ende(w,g,A,e?A:.97f*A,ein?(box?sel(Vp>0.f,ppl,pin*pa):pin*pa):pa,ein?Ta+5.f:(f)700.f,ein?(f)0.f:(f)1.f,&p->xs[e],G);if(ein&&box)mrun-=G[0]*A*tk;}
    else{int aus=p->t[e];f l;f t=th+offs[id];for(int L=0;L<LN;L++){float x=t[L];if(x>=720)x-=720;int ii=(int)(x*10);if(ii<0)ii=0;if(ii>7199)ii=7199;l[L]=(aus?liftE:liftI)[L][ii];}
     f q=l/(aus?dve:dvi)*20.f;f cf;for(int L=0;L<LN;L++){float x=q[L];int i=(int)x;if(i>8)i=8;cf[L]=x>=8?.675f:cft[i]+(x-i)*(cft[i+1]-cft[i]);}
     f Ae=mn(cf*(aus?c0e*VC(fe):c0i),(aus?(f).98f:VC(pl))*A);if(!aus){f mm=ab(w[1])/p->cc[e?n-1:0];Ae*=1.f/(1.f+VC(mq)*mm*mm);}
     if(!any(Ae>=1e-9f)){f c=sq(g*w[2]/w[0]);G[0]=0.f;G[1]=mx((f)1e3f,w[2]+w[0]*c*w[1]);G[2]=0.f;G[3]=0.f;p->xs[e]=G[1];}
     else{Cyl*z=&C[id];ende(w,g,A,Ae,z->m*R*z->T/z->V,z->T,z->Yb,&p->xs[e],G);f Ad=A*dt;cdm[id]+=G[0]*Ad;cdb[id]+=G[3]*Ad;cde[id]+=G[2]*Ad;}}
    Fl[0][o]=sg*G[0];Fl[1][o]=G[1];Fl[2][o]=sg*G[2];Fl[3][o]=sg*G[3];}
   const float cp=g*R/(g-1),hf0=.6f*cp*4*(g<1.36f?1.6f:1.f);const f hf=g<1.36f?hf0*htf:(f)hf0;
   if((zae&7)==0)for(int i=0;i<n;i++){f r=W[0][i],u=W[1][i],T=W[2][i]/(R*r),dh=p->dhy[i];f mu=1.8e-5f*sq(T*(1.f/300.f))*(1.f+.0004f*.4f*(T-300.f)),Re=r*ab(u)*dh/mu+2000.f;f ff=.079f*1.25f/sq(sq(Re));p->cfr[i]=.5f*rkf*(4.f*ff/dh*(1.f+p->per[i])+p->frk);p->cht[i]=hf*ff/dh;}
   f FA[4];for(int q=0;q<4;q++)FA[q]=Fl[q][0]*p->A[0];
   for(int i=0;i<n;i++){f h_=dt*p->iV[i],A1=p->A[i+1];for(int q=0;q<4;q++){f x=Fl[q][i+1]*A1;p->U[q][i]-=h_*(x-FA[q]);FA[q]=x;}f r=W[0][i],u=W[1][i],pp=W[2][i],au=ab(u);f kk=p->cfr[i]+.5f*sel(u>0.f,p->fx[i],p->rx[i]);kk=kk/(1.f+dt*kk*au);
    p->U[1][i]+=h_*pp*p->dA[i]-dt*kk*r*u*au;p->U[2][i]-=dt*p->cht[i]*(au+15.f)*(pp*(1.f/R)-p->Te*r);}
   if(p->hs){f x=dt*taui,e=x*(1.f-x*(.5f-x*(1.f/6.f)));for(int i=0;i<n;i++)if(p->sv[i][0]>0||p->sv[i][LN-1]>0){f pp=W[2][i],u=W[1][i],dp=(pp-p->ps[i])*e;p->ps[i]+=dp;f rt=pp/W[0][i],dr=p->sv[i]*dp/(rt*g);p->U[0][i]-=dr;p->U[1][i]-=dr*u;p->U[2][i]-=dr*(g/(g-1)*rt+.5f*u*u);p->U[3][i]-=dr*W[3][i];}}}
  for(int k=0;k<nj;k++){Junc*j=&J[k];f h_=dt/j->V;for(int q=0;q<4;q++)j->U[q]+=h_*JF[k][q];j->U[1]+=h_*JW[k][2]*(j->Ao-j->As);}
  pja+=JW[2][2]*dt;pjt+=dt;
  if(mode==5){f a_[4],b_[4];for(int k=0;k<2;k++){f*o=k?b_:a_,*U=J[2+k].U;o[0]=U[0];o[1]=U[1]/U[0];o[2]=mx((f)2e3f,(GE-1)*(U[2]-.5f*U[1]*o[1]));o[3]=U[3]/U[0];}mi z=a_[2]>=b_[2];f w[4];for(int q=0;q<4;q++)w[q]=sel(z,a_[q],b_[q]);f dp=ab(a_[2]-b_[2]),V=J[2].V;
   f md=mn(.75f*Aw*sq(2.f*w[0]*dp)*dt,.45f*V*w[0]*dp/(GE*w[2]));f h=(GE/(GE-1))*w[2]/w[0]+.5f*w[1]*w[1];f s=sel(z,md,-md)/V;f fx[4]={s,s*w[1],s*h,s*w[3]};for(int q=0;q<4;q++){J[2].U[q]-=fx[q];J[3].U[q]+=fx[q];}}
  for(int i=0;i<4;i++){Cyl*z=&C[i];f t=th+offs[i];t=sel(t>=720.f,t-720.f,t);f t2=t+dth,V=z->V,V2=volc(t2,a,rod,Abo,V0);f g=mx((f)1.24f,1.392f-7e-5f*z->T),cv=R/(g-1.f),p=z->m*R*z->T/V;
   mi zu=(t<s0+720.f)&(t2>=s0+720.f);z->mtr=sel(zu,z->m,z->mtr);z->ig=sel(zu,z->m*(1.f-z->Yb),z->ig);if(any(zu)){f xr=z->Yb,fu=z->m/mrf*crf;z->du=sel(zu,dur*(1.f+rdf*xr),z->du);z->ee=sel(zu,mx((f).3f,1.f-ref*mx((f)0.f,xr-.02f)),z->ee);z->sh=sel(zu,mn((f)30.f,kkf*mx((f)0.f,fu-.8f)*(4500.f/rpm)),z->sh);}f x1=sel(t>=360.f,t-720.f,t),x2=x1+dth;f dQ=0.f;mi br=(z->ig>0.f)&(x1>s0-1.f)&(x1<s0+z->sh+z->du+12.f);
   if(any(br)){f a_=mx((f)0.f,(x1-s0-z->sh)/z->du),b_=mx((f)0.f,(x2-s0-z->sh)/z->du);f w=sel(br,ex(-6.f*a_*a_*a_)-ex(-6.f*b_*b_*b_),(f)0.f);dQ=z->ig*2.80e6f*etc*z->ee*w;z->Yb=mn((f)1.f,z->Yb+z->ig/z->m*w);}
   if((zae&3)==0){f ug=2.28f*sp;mi hs=(x1>-30.f)&(x1<110.f);if(any(hs))ug+=sel(hs,3.24e-3f*Vd*600.f/(1.2e5f*.55e-3f)*.6f*mx((f)0.f,p-1.6e6f*pw(V/V0,(f)-1.3f))*1e-5f*.12f,(f)0.f);z->hc=hwf*3.26f*bo2*ex(.8f*lg(p*1e-3f)-.55f*lg(z->T)+.8f*lg(ug));}
   f Awd=2.f*Abo*1.15f+4.f*(V-V0)/bore,ql=z->hc*Awd*(z->T-470.f)*dt;f dV=V2-V,m0=z->m,mm=m0+cdm[i];f E=m0*cv*z->T+dQ-ql-p*dV+cde[i];f Tn=mx((f)150.f,E/(mm*cv));z->Yb=mx((f)0.f,mn((f)1.f,(z->Yb*m0+cdb[i])/mm));z->m=mm;z->T=Tn;z->V=V2;f p2=mm*R*Tn/V2,w=.5f*(p+p2)*dV;z->W+=w;z->Wp+=sel((t>=180.f)&(t<540.f),w,(f)0.f);}
  if(box){f Dd=VC(Dd),Ad=PI*Dd*Dd/4.f,rho=pa/(R*Ta),u=mdu/(rho*Ad);mdu+=dt*Ad/(VC(Ld)+.6f*Dd)*(pa-ppl-.5f*VC(Kd)*rho*u*ab(u));ppl=mx((f)4e4f,ppl+dt*1.4f*R*Ta/mx(Vp,(f)1e-4f)*(mdu-mrun));}
  zae++;th+=dth;win+=dth;mi um=win>=720.f;th=sel(th>=720.f,th-720.f,th);
  if(any(um)){int fertig=1;for(int l=0;l<LN;l++){if(um[l]){int c=cyc[l]<23?cyc[l]:23;float s=0,sp_=0,r=0,mt=0;for(int i=0;i<4;i++){s+=C[i].W[l];sp_+=C[i].Wp[l];r+=C[i].ig[l];mt+=C[i].mtr[l];hz[i][l][c]=C[i].ig[l];C[i].W[l]=0;C[i].Wp[l]=0;}hist[l][c]=s;hp[l][c]=sp_;hr[l][c]=r;hm[l][c]=mt;win[l]-=720;pjm[l]=pja[l]/pjt[l];pja[l]=pjt[l]=0;cyc[l]++;if(s!=s)return 1;}
    int c=cyc[l];if(c<ncmin)fertig=0;else if(c<ncmax){float x=hist[l][c-1],y=hist[l][c-2],z=hist[l][c-3];float m1=.5f*(x+y),m2=.5f*(y+z);if(fa(m1-m2)>tol*fa(m1)||fa(x-y)>4*tol*fa(m1))fertig=0;}}
   if(fertig)break;}}
 f mref=pa*Vd/(R*298.f);for(int l=0;l<LN;l++){int c=cyc[l];if(c>23)c=23;int N=2;{float x=hist[l][c-1],y=hist[l][c-2],z=hist[l][c-3];if(c>=8&&(fa(x-y)>4*tol*fa(x)||fa(.5f*(x-z))>tol*fa(x)))N=6;}float W=0,Wp=0,r=0,mt=0,zi[4]={0};for(int k=1;k<=N;k++){W+=hist[l][c-k]/N;Wp+=hp[l][c-k]/N;r+=hr[l][c-k]/N;mt+=hm[l][c-k]/N;for(int i=0;i<4;i++)zi[i]+=hz[i][l][c-k]/N;}float s=sp[l],fmep=(.50f+.060f*s+.0014f*s*s)*1e5f;float b=W/4/Vd[l]-fmep*S(fm);out_[0][l]=b*4*Vd[l]/(4*PI);out_[1][l]=r/4/mref[l];out_[2][l]=Wp/4/Vd[l]/1e5f;out_[3][l]=1-r/mt;for(int i=0;i<4;i++)out_[4+i][l]=zi[i]/mref[l];out_[8][l]=c;out_[9][l]=(pjm[l]-S(pa))/1000;}
 return 0;}
#ifndef __wasm__
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
static const char*nam[]={
#define X(n,d) #n,
PARS
#undef X
};
// Zeilen "key=v1,v2,.." je Spur; rpm-Liste am Ende: rpms=a,b,c
int main(int c,char**v){for(int i=0;i<NPAR;i++)for(int l=0;l<LN;l++)par[i][l]=std_[i];static float rl[400];int nr=0,kalt=0;
 for(int i=1;i<c;i++){char*e=strchr(v[i],'=');*e=0;char*k=v[i],*w=e+1;if(!strcmp(k,"rpms")){for(char*q=strtok(w,",");q;q=strtok(0,","))rl[nr++]=atof(q);continue;}
  #define G_(n,t) if(!strcmp(k,n)){t=atof(w);continue;}
  G_("dx",dx0)G_("dxi",dxi)G_("dxr",dxr)G_("cfl",cfl)G_("ncmin",ncmin)G_("ncmax",ncmax)G_("tol",tol)G_("kalt",kalt)
  int j=0;while(j<NPAR&&strcmp(nam[j],k))j++;if(j==NPAR){fprintf(stderr,"? %s\n",k);return 1;}float x=0;char*q=strtok(w,",");for(int l=0;l<LN;l++){if(q){x=atof(q);q=strtok(0,",");}par[j][l]=x;}}
 aufbau();for(int r=0;r<nr;r++){for(int l=0;l<LN;l++)par[p_rpm][l]=rl[r];if(kalt&&r)aufbau();int e=lauf();printf("%g",rl[r]);for(int l=0;l<LN;l++)printf(" %.3f",e?0./0.:out_[0][l]);printf(" c%d s%ld\n",(int)out_[8][0],schritte);schritte=0;}}
#endif
