#include "gv/engine.hpp"
#include <algorithm>
namespace gv{
void Physics::step(Body&b,float dt){b.vel.y-=18.f*dt;b.pos=b.pos+b.vel*dt;if(b.pos.y<=0){b.pos.y=0;b.vel.y=0;b.grounded=true;}}
void Engine::tick(float dt,const Input&in){Vec3 d=Vec3{in.moveX,0,in.moveZ}.normalized()*4.2f;player.vel.x=d.x;player.vel.z=d.z;if(in.jump&&player.grounded){player.vel.y=6.57f;player.grounded=false;}Physics::step(player,std::min(dt,1.f/30));}
}
