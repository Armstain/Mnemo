cmake_minimum_required(VERSION 3.22)
project(mnemovoice C)

# libtinyasr.a comes from scripts/build-tinyasr.sh (CI runs it before the app build).
# Without it for this ABI, the bridge still builds and says on-device speech isn't available.
set(TINYASR_DIR ${CMAKE_CURRENT_SOURCE_DIR}/tinyasr)
set(TINYASR_LIB ${TINYASR_DIR}/lib/${ANDROID_ABI}/libtinyasr.a)

add_library(mnemovoice SHARED mnemo_voice.c)
target_include_directories(mnemovoice PRIVATE ${TINYASR_DIR}/include)
target_link_options(mnemovoice PRIVATE -Wl,--gc-sections -Wl,-z,max-page-size=16384)

if(EXISTS ${TINYASR_LIB})
  message(STATUS "mnemovoice: linking ${TINYASR_LIB}")
  add_library(tinyasr STATIC IMPORTED)
  set_target_properties(tinyasr PROPERTIES IMPORTED_LOCATION ${TINYASR_LIB})
  target_compile_definitions(mnemovoice PRIVATE HAVE_TINYASR=1)
  target_link_libraries(mnemovoice PRIVATE tinyasr log dl m)
else()
  message(WARNING "mnemovoice: no ${TINYASR_LIB}; on-device speech is off in this build (run scripts/build-tinyasr.sh)")
endif()
