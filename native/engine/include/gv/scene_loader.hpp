#pragma once
#include "gv/math.hpp"
#include "gv/physics.hpp"
#include "gv/renderer.hpp"
#include <string>
#include <vector>
#include <cstdlib>
namespace gv{
struct SceneObject{Vec3 pos,size{1,1,1};std::string type;bool solid=true;};
struct LoadedScene{Vec3 spawn{0,1,0};std::vector<SceneObject> platforms,objects;float voidY=-20;bool ok=false;};
// Minimal scene-v4 JSON reader (numbers/strings by key scan). Full JSON lib integration pending.
class SceneLoader{
 static bool numAfter(const std::string&s,const std::string&key,size_t from,float&out,size_t*end=nullptr){
  auto p=s.find("\""+key+"\"",from);if(p==std::string::npos)return false;auto c=s.find(':',p);if(c==std::string::npos)return false;
  char*e=nullptr;out=std::strtof(s.c_str()+c+1,&e);if(end)*end=e-s.c_str();return e!=s.c_str()+c+1;}
 static std::vector<SceneObject> array(const std::string&s,const std::string&key){
  std::vector<SceneObject>out;auto p=s.find("\""+key+"\"");if(p==std::string::npos)return out;auto b=s.find('[',p);if(b==std::string::npos)return out;
  size_t i=b;int depth=0;
  while(i<s.size()){if(s[i]=='[')depth++;if(s[i]==']'&&--depth==0)break;
   if(s[i]=='{'){size_t j=i;int d=0;while(j<s.size()){if(s[j]=='{')d++;if(s[j]=='}'&&--d==0)break;j++;}
    std::string o=s.substr(i,j-i+1);SceneObject so;float v;
    if(numAfter(o,"x",0,v))so.pos.x=v;if(numAfter(o,"y",0,v))so.pos.y=v;if(numAfter(o,"z",0,v))so.pos.z=v;
    if(numAfter(o,"sx",0,v))so.size.x=v;if(numAfter(o,"sy",0,v))so.size.y=v;if(numAfter(o,"sz",0,v))so.size.z=v;
    auto t=o.find("\"type\"");if(t!=std::string::npos){auto q1=o.find('"',o.find(':',t)+1);auto q2=o.find('"',q1+1);if(q1!=std::string::npos&&q2!=std::string::npos)so.type=o.substr(q1+1,q2-q1-1);}
    if(o.find("\"solid\":false")!=std::string::npos||o.find("\"solid\": false")!=std::string::npos)so.solid=false;
    out.push_back(so);i=j;}
   i++;}
  return out;}
public:static LoadedScene load(const std::string&json){
  LoadedScene sc;if(json.find("\"format\"")==std::string::npos)return sc;
  auto sp=json.find("\"spawn\"");float v;
  if(sp!=std::string::npos){if(numAfter(json,"x",sp,v))sc.spawn.x=v;if(numAfter(json,"y",sp,v))sc.spawn.y=v;if(numAfter(json,"z",sp,v))sc.spawn.z=v;}
  if(numAfter(json,"voidY",0,v))sc.voidY=v;
  sc.platforms=array(json,"platforms");sc.objects=array(json,"objects");sc.ok=true;return sc;}
 static std::vector<AABB> solids(const LoadedScene&sc){std::vector<AABB>o;for(auto&p:sc.platforms)o.push_back(boxAABB(p.pos,p.size));for(auto&ob:sc.objects)if(ob.solid)o.push_back(boxAABB(ob.pos,ob.size));return o;}
};
}
