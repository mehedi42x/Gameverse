#pragma once
#include "gv/math.hpp"
#include <string>
#include <unordered_map>
#include <vector>
#include <chrono>
#include <cmath>
#include <algorithm>
namespace gv{
// Animation state machine (protected Boy/Girl states)
enum class AnimState{Idle,Walk,Run,Jump,Fall,Sit,Lie};
class Animation{AnimState s_=AnimState::Idle;float t_=0;
public:AnimState state()const{return s_;}float time()const{return t_;}
 void update(float speed,bool grounded,float vy,bool sit=false,bool lie=false,float dt=0.016f){
  AnimState n=lie?AnimState::Lie:sit?AnimState::Sit:!grounded?(vy>0?AnimState::Jump:AnimState::Fall):speed>5?AnimState::Run:speed>0.2f?AnimState::Walk:AnimState::Idle;
  if(n!=s_){s_=n;t_=0;}else t_+=dt;}
 float blend()const{return std::min(1.f,t_/0.18f);}};
// Orbit camera, settings zoom percent (100%=5m), follow default off handled by app
struct OrbitCamera{Vec3 target;float yaw=0,pitch=0.35f,distance=5.f;
 void setZoomPercent(float p){distance=5.f*100.f/std::clamp(p,50.f,200.f);}
 Vec3 position()const{float cp=std::cos(pitch);return{target.x+std::sin(yaw)*cp*distance,target.y+std::sin(pitch)*distance,target.z+std::cos(yaw)*cp*distance};}
 Vec3 forward()const{return Vec3{-std::sin(yaw),0,-std::cos(yaw)}.normalized();}};
// Input abstraction
struct InputState{float moveX=0,moveZ=0,camDX=0,camDY=0;bool jump=false,sprint=false,sit=false,lie=false;};
// Audio interface (platform impl pending)
class IAudio{public:virtual ~IAudio()=default;virtual void play(const std::string&id,float volume)=0;virtual void setMasterVolume(float)=0;};
class NullAudio:public IAudio{public:int played=0;float vol=1;void play(const std::string&,float)override{played++;}void setMasterVolume(float v)override{vol=v;}};
// Asset manager: cache + refcount + budget eviction (metadata level)
struct AssetInfo{std::string id,kind;size_t bytes=0;int refs=0;};
class AssetManager{std::unordered_map<std::string,AssetInfo>cache_;size_t budget_,used_=0;
public:explicit AssetManager(size_t budget=64u<<20):budget_(budget){}
 bool acquire(const std::string&id,const std::string&kind,size_t bytes){
  auto it=cache_.find(id);if(it!=cache_.end()){it->second.refs++;return true;}
  if(used_+bytes>budget_){ // evict unreferenced
   for(auto i=cache_.begin();i!=cache_.end()&&used_+bytes>budget_;){if(i->second.refs==0){used_-=i->second.bytes;i=cache_.erase(i);}else ++i;}
   if(used_+bytes>budget_)return false;}
  cache_[id]={id,kind,bytes,1};used_+=bytes;return true;}
 void release(const std::string&id){auto it=cache_.find(id);if(it!=cache_.end()&&it->second.refs>0)it->second.refs--;}
 size_t used()const{return used_;}size_t count()const{return cache_.size();}};
// Profiling
class Profiler{std::unordered_map<std::string,double>tot_;std::unordered_map<std::string,long long>cnt_;
public:struct Scope{Profiler&p;std::string n;std::chrono::steady_clock::time_point t0;
  Scope(Profiler&p_,std::string n_):p(p_),n(std::move(n_)),t0(std::chrono::steady_clock::now()){}
  ~Scope(){double ms=std::chrono::duration<double,std::milli>(std::chrono::steady_clock::now()-t0).count();p.tot_[n]+=ms;p.cnt_[n]++;}};
 double avgMs(const std::string&n)const{auto i=tot_.find(n);return i==tot_.end()?0:i->second/cnt_.at(n);}
 long long samples(const std::string&n)const{auto i=cnt_.find(n);return i==cnt_.end()?0:i->second;}};
}
