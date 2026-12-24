#pragma once
#include <functional>

// Called between pieces of a calculation with the finished share (0-1). Return false to stop.
// Set only by the generating thread; one generation runs at a time.
extern std::function<bool(float)> zt_on_piece;
