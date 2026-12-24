#pragma once
#include "zinogen.h"

#include <string>

void zg_set_error(const std::string& message);
int zg_threads(int requested);
// False (with an error set) when this chip lacks instructions the engine was built for.
bool zg_cpu_ok();
