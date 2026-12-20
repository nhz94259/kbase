# Native Go development

The KBase application is built with `bash build.sh --kbase`. Native parser and tokenizer dependencies are pinned in `go.mod`, `internal/common/environments.go`, and `tools/scripts/native_lib_version.sh`.

Provision local native libraries and resources with `uv run tools/scripts/download_dev_deps.py`. For image resources run `uv run deps/download_deps.py` and build the image using `deps/Dockerfile`. Keep these shared archives and model assets aligned with the checked-in versions.

Use `bash build.sh --test ./backend/kbase/...` for product unit tests and the documented integration tier against isolated PostgreSQL and model APIs. Native DeepDoc unit tests are included by the build script. For model-backed native tests use `bash build.sh --test-native` with the required model snapshot.

After a successful build, run the binary with `-h`. On Linux use LLD 20 where earlier versions produce binaries that crash before Go main. See `docs/kbase/development.md` and `docs/kbase/go-migration.md`.

## Native version and linking reference

> **Note**: If you use IDEs like GoLand to run/debug directly (via Run/Debug buttons), or run `go build` / `go run` from command line, set these CGO environment variables:
>
> ```bash
> RAGFLOW_DEPS="${HOME}/ragflow-native-libs"  # created by download_dev_deps.py
> # Native libs are fetched for the *host* platform by download_dev_deps.py
> # (override with RAGFLOW_TARGET_OS / RAGFLOW_TARGET_ARCH). ONNX Runtime static
> # libs are published for linux-x86_64, linux-aarch64, osx-arm64 and
> # osx-universal (Intel Macs use the universal archive — there is no osx-x86_64),
> # so the production DeepDoc backend links on all four. On Linux the link force-pulls
> # OrtGetApiBase and exports just it (--undefined=OrtGetApiBase + --dynamic-list,
> # no --whole-archive) with -fuse-ld=lld + -lstdc++; on macOS (ld64) it uses
> # -u _OrtGetApiBase + -export_dynamic + -lc++ instead (using ld64's -u rather
> # than -force_load to avoid pulling in unused objects from the static archive).
>
> # Resolve the version-stamped ORT archive path FIRST, in its own unquoted
> # assignment: the shell does not expand `*` inside the double-quoted
> # CGO_LDFLAGS below. If this lists more than one match, delete the stale
> # version dir — build.sh refuses to link two ORT versions.
> # Derive target platform and ORT prefix matching build.sh:
> TARGET_OS="${RAGFLOW_TARGET_OS:-$(uname -s)}"
> TARGET_ARCH="${RAGFLOW_TARGET_ARCH:-$(uname -m)}"
> case "$TARGET_OS" in
>   Linux|linux)   TARGET_OS="linux" ;;
>   Darwin|darwin) TARGET_OS="darwin" ;;
> esac
> case "$TARGET_ARCH" in
>   x86_64|amd64)  TARGET_ARCH="amd64" ;;
>   arm64|aarch64) TARGET_ARCH="arm64" ;;
> esac
> PLATFORM="${TARGET_OS}_${TARGET_ARCH}"
> case "$TARGET_OS-$TARGET_ARCH" in
>   linux-amd64)   ORT_PREFIX="onnxruntime-linux-x64-static_lib-" ;;
>   linux-arm64)   ORT_PREFIX="onnxruntime-linux-aarch64-static_lib-" ;;
>   darwin-arm64)  ORT_PREFIX="onnxruntime-osx-arm64-static_lib-" ;;
>   darwin-amd64)  ORT_PREFIX="onnxruntime-osx-universal-static_lib-" ;;
>   *)             ORT_PREFIX="onnxruntime-*-static_lib-" ;;
> esac
> ORT_A="$(ls ${RAGFLOW_DEPS}/onnxruntime/static_lib/${ORT_PREFIX}*/lib/libonnxruntime.a)"
>
> # Link flags differ between Linux (GNU ld) and macOS (ld64).
> # Prefer `build.sh` which derives the same flags automatically.
> if [ "$TARGET_OS" = "darwin" ]; then
>   ORT_LINK="-Wl,-export_dynamic -Wl,-u,_OrtGetApiBase ${ORT_A} -lc++"
>   # System libs mirror setup_cgo_env in build.sh for darwin: the frameworks are
>   # required by ONNX Runtime's Core ML / system integrations, and -liconv /
>   # -lresolv back the string/network code paths the static archive references.
>   SYS_LIBS="-framework CoreGraphics -framework CoreFoundation \
>     -framework Security -framework SystemConfiguration \
>     -framework Foundation \
>     -liconv -lresolv -lm -lpthread -ldl -lutil -lc -lc++"
> else
>   # The binding reaches ORT with dlopen(NULL)+dlsym("OrtGetApiBase"), so
>   # OrtGetApiBase is the only symbol that must be visible process-wide. Export
>   # just it via --dynamic-list — not a "local: *" version script, which hides
>   # Go's runtime type symbols and breaks PIE absolute relocations. There is
>   # deliberately no --whole-archive, so unreferenced kernels are dropped.
>   # The dynamic list lives in .cache/ (gitignored), matching build.sh.
>   mkdir -p .cache
>   printf '{\n  OrtGetApiBase;\n};\n' > .cache/ort_dynamic_list.txt
>   ORT_LINK="-Wl,--undefined=OrtGetApiBase -Wl,--dynamic-list=.cache/ort_dynamic_list.txt ${ORT_A} -lstdc++"
>   SYS_LIBS="-fuse-ld=lld -lm -lpthread -ldl -lrt -lgcc_s -lutil -lc"
> fi
>
> # Native libs are version-keyed under <lib>/v<version>/ (one mounted cache can
> # hold several versions at once), matching the layout download_dev_deps.py and
> # build.sh resolve. Resolve each version from its single source of truth — NOT
> # by glob + `head -1`, which silently pins the lexicographically-oldest version
> # in the cache (e.g. v0.1.12 over the pinned v0.1.16, dropping PPT97 slide
> # content). build.sh does exactly this in setup_cgo_env(); mirror it here.
> # Run this snippet from the ragflow repo root (where go.mod lives).
> source tools/scripts/native_lib_version.sh
> REPO_ROOT="$(pwd)"
> OFFICE_OXIDE_VERSION="$(go_module_version "github.com/yfedoseev/office_oxide/go" "$REPO_ROOT")"
> PDFIUM_STATIC_VERSION="$(pdfium_static_version "$REPO_ROOT")"
> PDF_OXIDE_VERSION="$(go_module_version "github.com/yfedoseev/pdf_oxide/go" "$REPO_ROOT")"
>
> OFFICE_OXIDE_PREFIX="${RAGFLOW_DEPS}/office_oxide/v${OFFICE_OXIDE_VERSION}"
> PDFIUM_PREFIX="${RAGFLOW_DEPS}/pdfium-static/v${PDFIUM_STATIC_VERSION}"
> PDF_OXIDE_PREFIX="${RAGFLOW_DEPS}/pdf_oxide/v${PDF_OXIDE_VERSION}"
> # Keep the Go link cache keyed to PDFium contents, even for a reissued archive
> # with the same version. Resolve the same linker paths as build.sh.
> if PDFIUM_LINK_DIR="$(pdfium_static_link_dir "${PDFIUM_PREFIX}/lib" "$TARGET_OS" "${REPO_ROOT}/.cache/pdfium")"; then
>   OFFICE_OXIDE_A="${OFFICE_OXIDE_PREFIX}/lib/liboffice_oxide.a"
>   PDFIUM_A="${PDFIUM_LINK_DIR}/libpdfium.a"
>   PDF_OXIDE_A="${PDF_OXIDE_PREFIX}/lib/${PLATFORM}/libpdf_oxide.a"
>   # macOS PDFium uses the system libc++ provided by the flags above.
>   PDFIUM_CXX_ARCHIVES=""
>   if [ "$TARGET_OS" = "linux" ]; then
>     PDFIUM_CXX_ARCHIVES="\"${PDFIUM_LINK_DIR}/libc++.a\" \"${PDFIUM_LINK_DIR}/libc++abi.a\""
>   fi
>
>   # Derive the include dir from the resolved office_oxide archive: the shell does
>   # not expand globs inside double quotes, so a literal
>   # ".../office_oxide/v*/include/..." passed to CGO_CFLAGS would never resolve and
>   # cgo would fail to find office_oxide.h on the first native compile.
>   export CGO_CFLAGS="-I$(dirname "$(dirname "$OFFICE_OXIDE_A")")/include/office_oxide_c"
>   export CGO_LDFLAGS="\
>       ${OFFICE_OXIDE_A} \
>       \"${PDFIUM_A}\" \
>       ${PDFIUM_CXX_ARCHIVES} \
>       ${PDF_OXIDE_A} \
>       ${ORT_LINK} \
>       ${SYS_LIBS}"
> else
>   unset CGO_CFLAGS CGO_LDFLAGS
>   printf '%s\n' 'Could not prepare PDFium linker inputs. Run uv run tools/scripts/download_dev_deps.py.' >&2
>   false
> fi
> ```
>
> When sourcing this block from a build script, check its exit status before invoking Go.
>
> All four native libraries are statically linked — no `LD_LIBRARY_PATH` or `-Wl,-rpath` needed.
>
> **ONNX Runtime is mandatory for the production binary.** The in-process (Go)
> DeepDoc backend is statically linked against `libonnxruntime.a`. On Linux the
> only symbol that must be visible process-wide is `OrtGetApiBase`: it is
> force-pulled with `-Wl,--undefined=OrtGetApiBase` and exported via
> `--dynamic-list` (no `--whole-archive`, so unreferenced kernels are dropped).
> On macOS (ld64) `OrtGetApiBase` is force-pulled with `-Wl,-u,_OrtGetApiBase`
> and exported with `-export_dynamic`. In both
> cases `OrtGetApiBase` is resolved at runtime through `dlopen(NULL)`. The org
> `onnxruntime_go` binding
> (github.com/infiniflow/onnxruntime_go, the mirror of yalue/onnxruntime_go) only
> needs `-ldl` to *compile*, so a binary built **without** ORT links
> successfully but dies at startup with:
> `Error looking up OrtGetApiBase in statically-linked ONNX Runtime` → fatal
> `no in-process DeepDoc backend serving`. The same fatal also fires when the
> `.ort` weights are missing from the model directory.
> Since `build.sh` (`build_kbase`) now **fails fast** when ORT is absent from
> `CGO_LDFLAGS`, this breakage surfaces at build time instead of at runtime. If
> you see `Error: ONNX Runtime static libraries are not linked`, run
> `uv run tools/scripts/download_dev_deps.py` (or pre-seed the versioned user
> cache at `${RAGFLOW_NATIVE_LIBS_DIR:-$HOME/ragflow-native-libs}/onnxruntime/static_lib
> `; CI mounts the host cache into the builder). There is no ORT-free
> production build path — if ORT is absent the binary fails at startup, so the
> remedy is always to seed the static lib above, never to build without it.

> **Note**: The ONNX Runtime native version is pinned in two places that must
> stay in sync. Bumping one and not the other fails the build with
> `Error: ONNX Runtime version is inconsistent`:
> - `internal/common/environments.go` — `DeepDocORTVersion`
> - `Dockerfile` — `ARG ORT_VERSION`
>
> `build.sh` and `tools/scripts/download_dev_deps.py` derive the ORT version at
> build/download time from `DeepDocORTVersion` in `environments.go` (the Go const
> is the single source of truth), so the downloader has no separate `ORT_VERSION`
> pin to edit. To upgrade ORT, edit the two entries above to the same version,
> then run the check.
>
> `build.sh` runs this consistency check automatically before the Go build
> (through `check_go_deps`) and fails fast on any mismatch. Run it on demand
> with `./build.sh --check-ort-version`.

> **Note**: `build.sh` also guards ONNX Runtime **archive integrity** and the
> **link cache**, because a silently-stale `.a` is easy to miss:
> - `check_onnxruntime_deps` compares the local release ZIP under `deps/`
>   (`onnxruntime-v<ver>-<target>.zip`, e.g. `-linux-x86_64` / `-osx-arm64`)
>   against the SHA-256 digest pinned in
>   `build.sh`, without a network request. The downloader separately checks the
>   published `onnxruntime-v<ver>-<target>.zip.sha256` sidecar. A local ZIP
>   mismatch only emits a warning with the expected/actual SHA-256 and the
>   refresh command (`rm -f <zip>` + `uv run tools/scripts/download_dev_deps.py`);
>   the build continues checking and linking the extracted static libraries. On CI
>   the version-keyed cache is mounted from the build host and no local ZIP is
>   present, so the sha256 check is skipped there and the mounted cache seed is
>   treated as authoritative. This matters because the `onnxruntime_go` binding reaches
>   ORT only through the OrtApi function-pointer table
>   (`ort_api->SessionGetInitializer*`), so a `.a` lacking a custom slot links
>   successfully and only crashes at runtime — not at link time.
> - The link passes `CGO_LDFLAGS` a version-stamped path
>   `onnxruntime/static_lib/v<ver>-<sha256:0:16>/libonnxruntime.a`. Go's build
>   cache keys `CGO_LDFLAGS` as a string and does NOT hash the referenced `.a`,
>   so swapping the `.a` in place (same path, re-issued under the same name)
>   would otherwise silently reuse a stale linked binary. Stamping the path with
>   the archive's sha256 changes the flag string whenever the content changes →
>   automatic relink. If you ever see a stale-`.a` crash after an ORT re-issue,
>   re-run `uv run tools/scripts/download_dev_deps.py`
>   so the stamp moves; a plain `go clean -cache` also forces it.
