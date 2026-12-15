#pragma once
#include "gv/math.hpp"
#include <cstdint>
#include <vector>
#include <algorithm>
namespace gv{
struct Color{uint8_t r=255,g=255,b=255,a=255;};
struct DrawBox{Vec3 center,size;Color color;};
struct RenderStats{int drawCalls=0,triangles=0,culled=0;};
class IRenderer{public:virtual ~IRenderer()=default;virtual void beginFrame()=0;virtual void drawBox(const DrawBox&)=0;virtual RenderStats endFrame()=0;};
// Headless/software renderer: painter-sorted projected rectangles, used for tests/preview fallback. NOT OpenGL ES.
class SoftwareRenderer:public IRenderer{
 int w_,h_;std::vector<Color> fb_;std::vector<DrawBox> queue_;RenderStats stats_;
public:SoftwareRenderer(int w=320,int h=180):w_(w),h_(h),fb_(w*h){}
 void beginFrame()override{std::fill(fb_.begin(),fb_.end(),Color{20,24,48,255});queue_.clear();stats_={};}
 void drawBox(const DrawBox&b)override{queue_.push_back(b);}
 RenderStats endFrame()override{
  std::sort(queue_.begin(),queue_.end(),[](auto&a,auto&b){return a.center.z>b.center.z;});
  for(auto&b:queue_){float depth=std::max(1.f,b.center.z+10.f);int cx=int(w_/2+b.center.x/depth*w_);int cy=int(h_/2-b.center.y/depth*h_);int sx=std::max(1,int(b.size.x/depth*w_));int sy=std::max(1,int(b.size.y/depth*h_));
   if(cx+sx<0||cx-sx>=w_||cy+sy<0||cy-sy>=h_){stats_.culled++;continue;}
   for(int y=std::max(0,cy-sy);y<std::min(h_,cy+sy);y++)for(int x=std::max(0,cx-sx);x<std::min(w_,cx+sx);x++)fb_[y*w_+x]=b.color;
   stats_.drawCalls++;stats_.triangles+=12;}
  return stats_;}
 Color pixel(int x,int y)const{return fb_[y*w_+x];}int width()const{return w_;}int height()const{return h_;}
};
}
