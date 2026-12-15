#pragma once
#include "gv/math.hpp"
#include <vector>
#include <algorithm>
#include <cmath>
namespace gv{
struct AABB{Vec3 min,max;bool overlaps(const AABB&o)const{return min.x<o.max.x&&max.x>o.min.x&&min.y<o.max.y&&max.y>o.min.y&&min.z<o.max.z&&max.z>o.min.z;}};
inline AABB boxAABB(Vec3 c,Vec3 s){return{{c.x-s.x/2,c.y-s.y/2,c.z-s.z/2},{c.x+s.x/2,c.y+s.y/2,c.z+s.z/2}};}
struct Character{Vec3 pos,vel;float half=0.35f,height=1.8f;bool grounded=false;
 AABB aabb()const{return{{pos.x-half,pos.y,pos.z-half},{pos.x+half,pos.y+height,pos.z+half}};}};
// Protected character controller: walk 4.2 sprint 6 jump 1.20m (matches live game)
class CharacterController{
public:static constexpr float WALK=4.2f,SPRINT=6.f,GRAVITY=18.f,JUMP=6.57f;
 static void step(Character&c,Vec3 wish,bool sprint,bool jump,float dt,const std::vector<AABB>&solids){
  wish.y=0;float sp=sprint?SPRINT:WALK;Vec3 v=wish.normalized()*sp;
  c.vel.x=v.x;c.vel.z=v.z;
  if(jump&&c.grounded){c.vel.y=JUMP;c.grounded=false;}
  c.vel.y-=GRAVITY*dt;
  // axis separated swept-ish substeps
  int steps=std::max(1,int(std::ceil(std::max({std::abs(c.vel.x),std::abs(c.vel.y),std::abs(c.vel.z)})*dt/0.1f)));
  float sdt=dt/steps;c.grounded=false;
  for(int i=0;i<steps;i++){
   c.pos.x+=c.vel.x*sdt;for(auto&s:solids)if(c.aabb().overlaps(s)){c.pos.x=c.vel.x>0?s.min.x-c.half-0.001f:s.max.x+c.half+0.001f;c.vel.x=0;}
   c.pos.z+=c.vel.z*sdt;for(auto&s:solids)if(c.aabb().overlaps(s)){c.pos.z=c.vel.z>0?s.min.z-c.half-0.001f:s.max.z+c.half+0.001f;c.vel.z=0;}
   c.pos.y+=c.vel.y*sdt;for(auto&s:solids)if(c.aabb().overlaps(s)){if(c.vel.y<=0){c.pos.y=s.max.y;c.grounded=true;}else c.pos.y=s.min.y-c.height-0.001f;c.vel.y=0;}
  }
  if(c.pos.y<=0){c.pos.y=0;if(c.vel.y<0)c.vel.y=0;c.grounded=true;}
 }
};
}
