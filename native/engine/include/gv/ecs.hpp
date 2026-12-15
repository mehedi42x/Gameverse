#pragma once
#include <cstdint>
#include <unordered_map>
#include <vector>
namespace gv{using Entity=std::uint32_t;class Registry{Entity next_=1;std::vector<Entity> alive_;public:Entity create(){auto e=next_++;alive_.push_back(e);return e;}bool alive(Entity e)const{for(auto a:alive_)if(a==e)return true;return false;}std::size_t count()const{return alive_.size();}};}
