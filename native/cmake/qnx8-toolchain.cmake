# QNX 8.0 (SDP 8.0) cross toolchain for the DrivePulse PPS daemon.
#
#   mkdir -p build-qnx8 && cd build-qnx8
#   cmake -DCMAKE_TOOLCHAIN_FILE=../cmake/qnx8-toolchain.cmake ..
#   make
#
# Set QNX_HOST / QNX_TARGET yourself (source qnxsdp-env.sh) and override
# QNX_ARCH for aarch64 (Pi 5, i.MX 8) or x86_64 targets.

if(NOT DEFINED ENV{QNX_HOST} OR NOT DEFINED ENV{QNX_TARGET})
  message(FATAL_ERROR "source the QNX SDP 8.0 environment first (qnxsdp-env.sh)")
endif()

set(CMAKE_SYSTEM_NAME QNX)
set(CMAKE_SYSTEM_VERSION 8.0)

if(NOT DEFINED QNX_ARCH)
  set(QNX_ARCH "aarch64le")
endif()

if(QNX_ARCH STREQUAL "aarch64le")
  set(CMAKE_SYSTEM_PROCESSOR aarch64)
  set(DRIVEPULSE_QCC_VARIANT "gcc_ntoaarch64le")
  set(DRIVEPULSE_NTO_TOOL_PREFIX "ntoaarch64")
elseif(QNX_ARCH STREQUAL "x86_64")
  set(CMAKE_SYSTEM_PROCESSOR x86_64)
  set(DRIVEPULSE_QCC_VARIANT "gcc_ntox86_64")
  set(DRIVEPULSE_NTO_TOOL_PREFIX "ntox86_64")
else()
  message(FATAL_ERROR "QNX_ARCH must be aarch64le or x86_64, got: ${QNX_ARCH}")
endif()

# CMake needs the explicit .exe for a full tool path on a Windows host.
if(CMAKE_HOST_WIN32)
  set(DRIVEPULSE_EXE_SUFFIX ".exe")
else()
  set(DRIVEPULSE_EXE_SUFFIX "")
endif()

# qcc/q++ select the target through -V<variant>; q++ compiles sources as C++.
set(CMAKE_C_COMPILER "$ENV{QNX_HOST}/usr/bin/qcc${DRIVEPULSE_EXE_SUFFIX}")
set(CMAKE_CXX_COMPILER "$ENV{QNX_HOST}/usr/bin/q++${DRIVEPULSE_EXE_SUFFIX}")
set(CMAKE_C_COMPILER_ARG1 "-V${DRIVEPULSE_QCC_VARIANT}")
set(CMAKE_CXX_COMPILER_ARG1 "-V${DRIVEPULSE_QCC_VARIANT}")
set(CMAKE_AR "$ENV{QNX_HOST}/usr/bin/${DRIVEPULSE_NTO_TOOL_PREFIX}-ar${DRIVEPULSE_EXE_SUFFIX}" CACHE FILEPATH "")
set(CMAKE_RANLIB "$ENV{QNX_HOST}/usr/bin/${DRIVEPULSE_NTO_TOOL_PREFIX}-ranlib${DRIVEPULSE_EXE_SUFFIX}" CACHE FILEPATH "")

set(CMAKE_FIND_ROOT_PATH $ENV{QNX_TARGET} $ENV{QNX_HOST})
set(CMAKE_FIND_ROOT_PATH_MODE_PROGRAM NEVER)
set(CMAKE_FIND_ROOT_PATH_MODE_LIBRARY ONLY)
set(CMAKE_FIND_ROOT_PATH_MODE_INCLUDE ONLY)
