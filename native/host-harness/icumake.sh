#!/bin/sh
set -e
cd /opt/skia-src/third_party/externals/icu/source
mkdir -p /tmp/icuobj
CFLAGS="-O1 -fPIC -fno-exceptions -DU_USING_ICU_NAMESPACE=0 -DU_DISABLE_RENAMING=0 -DU_COMMON_IMPLEMENTATION -DU_STATIC_IMPLEMENTATION -DU_I18N_IMPLEMENTATION -DU_ENABLE_DYLOAD=0 -D_XOPEN_SOURCE=0 -Icommon -Ii18n"
N=0
for f in common/*.cpp i18n/*.cpp; do
  out="/tmp/icuobj/$(echo $f | tr / _).o"
  g++ $CFLAGS -std=c++17 -c "$f" -o "$out" &
  N=$((N+1))
  if [ $((N % 4)) -eq 0 ]; then wait; fi
done
wait
ls /tmp/icuobj/*.o | wc -l
