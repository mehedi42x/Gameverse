#include "gv/engine.hpp"
#include <cassert>
int main(){gv::Engine e;auto a=e.scene.registry.create();assert(e.scene.registry.alive(a));e.tick(1.f/60,{0,1,true});assert(e.player.pos.z>0);for(int i=0;i<120;i++)e.tick(1.f/60,{});assert(e.player.grounded&&e.player.pos.y==0);return 0;}
