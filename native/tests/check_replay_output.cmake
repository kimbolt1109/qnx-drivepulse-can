# CTest helper: run the host replay CLI and compare its stdout with the committed
# expected file. Also checks that the committed DBC is the fixture's embedded DBC.
#
#   cmake -DCLI=... -DDBC=... -DREPLAY=... -DEXPECTED=... -DFIXTURE=... -P check_replay_output.cmake

cmake_minimum_required(VERSION 3.20)

foreach(required CLI DBC REPLAY EXPECTED FIXTURE)
  if(NOT DEFINED ${required})
    message(FATAL_ERROR "check_replay_output.cmake: -D${required}=... is required")
  endif()
endforeach()

file(READ "${FIXTURE}" fixture_text)
string(JSON fixture_dbc GET "${fixture_text}" dbc)
file(READ "${DBC}" committed_dbc)
string(REPLACE "\r\n" "\n" committed_dbc "${committed_dbc}")
if(NOT "${committed_dbc}" STREQUAL "${fixture_dbc}")
  message(FATAL_ERROR "${DBC} differs from the DBC embedded in ${FIXTURE}; "
                      "regenerate it with: python tools/make_replay.py")
endif()

execute_process(
  COMMAND "${CLI}" --replay "${REPLAY}" --dbc "${DBC}"
  OUTPUT_VARIABLE actual
  ERROR_VARIABLE errors
  RESULT_VARIABLE exit_code)
if(NOT exit_code EQUAL 0)
  message(FATAL_ERROR "host_can_cli --replay exited with ${exit_code}: ${errors}")
endif()

file(READ "${EXPECTED}" expected)
string(REPLACE "\r\n" "\n" actual "${actual}")
string(REPLACE "\r\n" "\n" expected "${expected}")
if(NOT "${actual}" STREQUAL "${expected}")
  get_filename_component(cli_dir "${CLI}" DIRECTORY)
  set(actual_copy "${cli_dir}/drivepulse-demo.actual.txt")
  file(WRITE "${actual_copy}" "${actual}")
  message(FATAL_ERROR "replay output differs from ${EXPECTED}; actual output saved to ${actual_copy}")
endif()
message(STATUS "replay output matches ${EXPECTED}")
