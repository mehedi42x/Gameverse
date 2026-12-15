#pragma once
// GameVerse Developer C++20 SDK (sandbox ABI v1, capability based)
namespace gv::sdk{
void message(const char*); void add_score(int); void heal(int); void damage(int);
void win(); void lose(); float player_x(); float player_y(); float player_z(); float time();
}
extern "C" void gv_on_start(); extern "C" void gv_on_update(float dt); extern "C" void gv_on_collect(int id);
