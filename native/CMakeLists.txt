cmake_minimum_required(VERSION 3.20)

project(drivepulse_can LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
# QNX hides its extension APIs (clock_gettime, SIGEV_*) from strict -std=c++17, so the
# QNX build uses -std=gnu++17; host builds stay strict.
if(CMAKE_SYSTEM_NAME STREQUAL "QNX")
  set(CMAKE_CXX_EXTENSIONS ON)
else()
  set(CMAKE_CXX_EXTENSIONS OFF)
endif()

if(MSVC)
  add_compile_options(/W4)
else()
  add_compile_options(-Wall -Wextra -Wpedantic)
endif()

enable_testing()

add_library(can_core STATIC core/can_dbc_decoder.cpp core/replay_parser.cpp)
target_include_directories(can_core PUBLIC core)

add_executable(host_can_cli platform/host/host_can_cli.cpp)
target_link_libraries(host_can_cli PRIVATE can_core)

set(CAN_VECTORS_PATH
    "${CMAKE_CURRENT_SOURCE_DIR}/../tests/fixtures/can_vectors.json"
    CACHE FILEPATH "Shared golden CAN vectors for the decoder parity test")

add_executable(test_can_decoder tests/test_can_decoder.cpp)
target_include_directories(test_can_decoder PRIVATE tests)
target_link_libraries(test_can_decoder PRIVATE can_core)
target_compile_definitions(test_can_decoder PRIVATE CAN_VECTORS_PATH="${CAN_VECTORS_PATH}")
add_test(NAME can_decoder_parity COMMAND test_can_decoder)

add_executable(test_replay_parser tests/test_replay_parser.cpp)
target_link_libraries(test_replay_parser PRIVATE can_core)
add_test(NAME replay_parser COMMAND test_replay_parser)

add_executable(test_replay_session tests/test_replay_session.cpp)
target_include_directories(test_replay_session PRIVATE tests)
target_link_libraries(test_replay_session PRIVATE can_core)
target_compile_definitions(test_replay_session PRIVATE CAN_VECTORS_PATH="${CAN_VECTORS_PATH}")
add_test(NAME replay_session COMMAND test_replay_session)

# The committed demo replay must decode to the committed expected output through the
# real host CLI (simulated clock). The QNX run is diffed against the same file.
add_test(NAME replay_expected_output
  COMMAND ${CMAKE_COMMAND}
    -DCLI=$<TARGET_FILE:host_can_cli>
    -DDBC=${CMAKE_CURRENT_SOURCE_DIR}/replay/drivepulse.dbc
    -DREPLAY=${CMAKE_CURRENT_SOURCE_DIR}/replay/drivepulse-demo.txt
    -DEXPECTED=${CMAKE_CURRENT_SOURCE_DIR}/replay/drivepulse-demo.expected.txt
    -DFIXTURE=${CAN_VECTORS_PATH}
    -P ${CMAKE_CURRENT_SOURCE_DIR}/tests/check_replay_output.cmake)

# The PPS daemon only compiles against the QNX SDP 8.0 headers and libraries.
# qnx8-toolchain.cmake sets CMAKE_SYSTEM_NAME to "QNX"; STREQUAL is case sensitive.
# slog2f lives in libslog2. The SDP 8.0.6 sysroot has no libpps, so the PPS lines are
# encoded by can_core itself (encode_pps_delta) and written with write().
if(CMAKE_SYSTEM_NAME STREQUAL "QNX")
  add_executable(qnx_pps_daemon platform/qnx8/qnx_pps_daemon.cpp)
  target_link_libraries(qnx_pps_daemon PRIVATE can_core slog2)
endif()
