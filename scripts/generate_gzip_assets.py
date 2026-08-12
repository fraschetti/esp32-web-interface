Import("env")

# Regenerates .gz siblings for every first-party static asset (index.html,
# data/*.js, data/*.css, data/*.html) before every build, so the filesystem
# image always ships current, pre-compressed content -- see handleFileRead()'s
# .gz-preferring lookup in esp32-web-interface.ino. Runs unconditionally
# rather than only when a source file's mtime changed: gzipping something
# this small is effectively free, and unconditional regeneration can never
# go stale the way an mtime check could if a file's timestamp doesn't
# actually reflect its content (e.g. after a fresh git checkout).
#
# Scoped to first-party files only -- the third-party minified libraries
# (chart.min.js.gz, jquery.core.min.js.gz, etc.) are hand-gzipped once and
# committed, since they essentially never change.
#
# subscription.js is deliberately not special-cased here: it usually doesn't
# exist at all (see handleFileRead()'s subscription.js fallback), and even
# when it does, its content is a single short runtime-generated assignment --
# too small for gzip's own header/footer overhead to pay for itself, which
# the size check below catches generically rather than by hardcoding its name.

import glob
import gzip
import os
import shutil

project_dir = env.subst("$PROJECT_DIR")
data_dir = os.path.join(project_dir, "data")

candidates = set()
candidates.update(glob.glob(os.path.join(data_dir, "*.js")))
candidates.update(glob.glob(os.path.join(data_dir, "*.css")))
candidates.update(glob.glob(os.path.join(data_dir, "*.html")))

regenerated = []
for src_path in sorted(candidates):
    name = os.path.basename(src_path)
    if name.endswith(".min.js"):
        continue  # third-party libraries are hand-gzipped once and committed
    if name == "assetloader.js":
        continue  # always served dynamically (handleAssetLoader() reads the
                  # plain file to substitute the cache version in) -- never
                  # served through the static .gz-preferring path, so a .gz
                  # sibling for it would just be unused dead weight
    if not os.path.isfile(src_path):
        continue  # e.g. subscription.js, which usually doesn't exist

    gz_path = src_path + ".gz"
    with open(src_path, "rb") as f_in, gzip.open(gz_path, "wb", compresslevel=9) as f_out:
        shutil.copyfileobj(f_in, f_out)

    original_size = os.path.getsize(src_path)
    compressed_size = os.path.getsize(gz_path)
    # Require a meaningful reduction, not just any positive one -- a
    # technically-smaller-but-barely-so .gz still costs a real extra
    # SPIFFS.exists() lookup on every request for it server-side, and the
    # client still pays (admittedly tiny) decompression cost, for savings
    # that don't justify keeping a second near-duplicate file in flash at
    # all. 10% is a conservative, easy-to-justify floor -- comfortably above
    # gzip's fixed per-file overhead, well below what any of these
    # text-based assets actually achieve in practice.
    if compressed_size >= original_size * 0.9:
        os.remove(gz_path)
        continue

    regenerated.append(name)

print("generate_gzip_assets: regenerated .gz for {}".format(", ".join(regenerated)))
