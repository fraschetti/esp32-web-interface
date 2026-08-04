Import("env")

# Seeds data/.cache-version with a fresh build identity before every build, in
# the form "<build_epoch>_v0". The device reads this to fill in the
# __CACHE_VERSION__ placeholder in index.html (see esp32-web-interface.ino,
# handleFileRead()'s index.html special case), and bumps the "_vN" suffix at
# runtime whenever a file is uploaded/deleted/created through /edit -- so a
# runtime file replacement busts caches too, not just a fresh flash.
#
# This file is intentionally not tracked in git (see .gitignore); its only
# job is to be different from whatever was there before.

import os
import time

project_dir = env.subst("$PROJECT_DIR")
version_path = os.path.join(project_dir, "data", ".cache-version")

build_epoch = int(time.time())
seed = "{}_v0".format(build_epoch)

with open(version_path, "w") as f:
    f.write(seed)

print("generate_cache_version: seeded data/.cache-version = {}".format(seed))
