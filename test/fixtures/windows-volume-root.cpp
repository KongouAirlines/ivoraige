// SPDX-License-Identifier: MIT
// Read-only probe: supply a local volume root and a normal directory. No ACL edits.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include "../../native/windows/private-files.h"

int wmain(int argc, wchar_t** argv) {
  using namespace ivoraige::win::private_files;
  if (argc != 3) return 2;
  const auto root = openEntry(argv[1]);
  const auto folder = openEntry(argv[2]);
  if (!safeAncestorAccess(root.get(), true, DELETE)) return 3;
  // A share isn't a drive root. A SUBST drive looks like one until handle resolution.
  if (safeAncestorAccess(root.get(), false, DELETE) ||
      safeAncestorAccess(folder.get(), true, DELETE) ||
      safeAncestorAccess(folder.get(), false, DELETE) ||
      safeAncestorAccess(INVALID_HANDLE_VALUE, true, DELETE)) return 4;
  constexpr ACCESS_MASK forbidden[] = {FILE_DELETE_CHILD, WRITE_DAC, WRITE_OWNER, FILE_ADD_FILE, FILE_ADD_SUBDIRECTORY};
  for (const auto right : forbidden) {
    if (safeAncestorAccess(root.get(), true, right | DELETE)) return 5;
  }
  return 0;
}
