#pragma once
#include <cmath>
namespace gv{struct Vec3{float x=0,y=0,z=0;Vec3 operator+(Vec3 o)const{return{x+o.x,y+o.y,z+o.z};}Vec3 operator*(float s)const{return{x*s,y*s,z*s};}float length()const{return std::sqrt(x*x+y*y+z*z);}Vec3 normalized()const{float l=length();return l?Vec3{x/l,y/l,z/l}:Vec3{};}};}
