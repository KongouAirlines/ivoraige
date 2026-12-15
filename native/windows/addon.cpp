// SPDX-License-Identifier: MIT
// Stable Node-API only. No private Node/libuv handles cross this boundary.
#define NAPI_VERSION 8
#include <node_api.h>
#include "pipe.h"
#include "private-files.h"
#include <array>
#include <cstring>

// An unnamed namespace puts a source-path hash in MSVC's RTTI. A verified
// release must also rebuild byte-for-byte in another checkout.
namespace ivoraige::addon {
using namespace ivoraige::pipe;
constexpr size_t limit = 1024 * 1024;

void check(napi_status result) {
  if (result != napi_ok) fail(ERROR_INVALID_PARAMETER);
}

napi_value string(napi_env env, const char* value) {
  napi_value out;
  check(napi_create_string_utf8(env, value, NAPI_AUTO_LENGTH, &out));
  return out;
}

napi_value text(napi_env env, const std::wstring& value) {
  napi_value out;
  check(napi_create_string_utf16(env, reinterpret_cast<const char16_t*>(value.data()), value.size(), &out));
  return out;
}

napi_value number(napi_env env, DWORD n) {
  napi_value out;
  check(napi_create_uint32(env, n, &out));
  return out;
}

napi_value error(napi_env env, DWORD code) {
  napi_value out;
  check(napi_create_error(env, nullptr, string(env, "Windows host operation failed"), &out));
  check(napi_set_named_property(env, out, "win32", number(env, code)));
  return out;
}

struct Args {
  napi_env env;
  std::array<napi_value, 3> values{};
  Args(napi_env e, napi_callback_info info) : env(e) {
    size_t n = values.size();
    check(napi_get_cb_info(env, info, &n, values.data(), nullptr, nullptr));
  }
  std::wstring wide(size_t index) const {
    size_t length = 0;
    check(napi_get_value_string_utf16(env, values.at(index), nullptr, 0, &length));
    require(length < 32768);
    std::wstring out(length + 1, L'\0');
    check(napi_get_value_string_utf16(env, values.at(index),
      reinterpret_cast<char16_t*>(out.data()), out.size(), &length));
    out.resize(length);
    require(out.find(L'\0') == std::wstring::npos);
    return out;
  }
  bool flag(size_t index) const {
    bool out;
    check(napi_get_value_bool(env, values.at(index), &out));
    return out;
  }
};

template<napi_value (*F)(const Args&)>
napi_value invoke(napi_env env, napi_callback_info info) noexcept {
  try {
    return F(Args(env, info));
  } catch (const std::system_error& e) {
    try { napi_throw(env, error(env, e.code().value())); } catch (...) {
      napi_throw_error(env, nullptr, "Windows host operation failed");
    }
  } catch (...) { napi_throw_error(env, nullptr, "Windows host operation failed"); }
  return nullptr;
}

// Filesystem mutations settle only once the actual OS call has returned.
// A caller timing out is never a substitute for completion of a mutation.
struct FileWork {
  std::string op;
  std::wstring path, target;
  napi_deferred deferred{};
  napi_async_work work{};
  DWORD failure{};
  static void execute(napi_env, void* data) noexcept {
    auto& job = *static_cast<FileWork*>(data);
    try { ivoraige::win::privateFileOperation(job.op, job.path, job.target); }
    catch (const std::system_error& e) { job.failure = e.code().value(); }
    catch (...) { job.failure = ERROR_GEN_FAILURE; }
  }
  static void complete(napi_env env, napi_status status, void* data) noexcept {
    std::unique_ptr<FileWork> job(static_cast<FileWork*>(data));
    napi_delete_async_work(env, job->work);
    if (status != napi_ok) job->failure = ERROR_OPERATION_ABORTED;
    try {
      if (job->failure) napi_reject_deferred(env, job->deferred, error(env, job->failure));
      else napi_resolve_deferred(env, job->deferred, string(env, "ok"));
    } catch (...) { napi_throw_error(env, nullptr, "Windows file result unavailable"); }
  }
};

napi_value files(const Args& args) {
  const auto env = args.env;
  auto job = std::make_unique<FileWork>();
  const auto op = args.wide(0);
  require(op == L"assertFile" || op == L"assertDirectory" || op == L"createFile" ||
          op == L"createDirectory" || op == L"moveReplace");
  for (const auto ch : op) job->op.push_back(static_cast<char>(ch));
  job->path = args.wide(1);
  job->target = args.wide(2);
  napi_value promise;
  check(napi_create_promise(env, &job->deferred, &promise));
  check(napi_create_async_work(env, nullptr, string(env, "ivoraige.file"), FileWork::execute,
                               FileWork::complete, job.get(), &job->work));
  if (napi_queue_async_work(env, job->work) != napi_ok) {
    napi_delete_async_work(env, job->work);
    fail(ERROR_BUSY);
  }
  job.release();
  return promise;
}

struct Pipe {
  Handle handle;
  bool server, accepting, authenticated = false, reading = false, writing = false, closing = false;
  explicit Pipe(Handle h, bool listener) : handle(std::move(h)), server(listener), accepting(listener) {}
  void close() {
    if (handle && !closing) {
      closing = true;
      // Pending operations retain this object and their OVERLAPPED buffers.
      // No handle reuse is possible before the last completion.
      CancelIoEx(handle.get(), nullptr);
    }
  }
};
using Ref = std::shared_ptr<Pipe>;
constexpr napi_type_tag pipeTag = {0x9134f582a31d496cULL, 0xb5ef0c30779282caULL};

Ref endpoint(const Args& args) {
  bool tagged = false;
  check(napi_check_object_type_tag(args.env, args.values[0], &pipeTag, &tagged));
  require(tagged);
  void* data;
  check(napi_get_value_external(args.env, args.values[0], &data));
  auto ref = *static_cast<Ref*>(data);
  require(ref && !ref->closing);
  return ref;
}

napi_value openPipe(const Args& args) {
  const auto env = args.env;
  auto name = args.wide(0);
  const bool server = args.flag(1);
  DWORD pid = 0;
  auto h = server ? listen(name, args.flag(2)) : connect(name, pid);
  auto ref = std::make_unique<Ref>(std::make_shared<Pipe>(std::move(h), server));
  napi_value out, value;
  check(napi_create_object(env, &out));
  check(napi_create_external(env, ref.get(), [](napi_env, void* ptr, void*) {
    std::unique_ptr<Ref> owner(static_cast<Ref*>(ptr));
    if (*owner) (*owner)->close();
  }, nullptr, &value));
  ref.release();
  check(napi_type_tag_object(env, value, &pipeTag));
  check(napi_set_named_property(env, out, "handle", value));
  check(napi_set_named_property(env, out, "peerSid", text(env, currentSid())));
  check(napi_set_named_property(env, out, "peerPid", number(env, pid)));
  return out;
}

napi_value closePipe(const Args& args) {
  auto pipe = endpoint(args);
  pipe->close();
  void* data;
  check(napi_get_value_external(args.env, args.values[0], &data));
  static_cast<Ref*>(data)->reset();
  return nullptr;
}

// Pin the process object while the authenticated peer is alive. The handle
// never grants termination rights and cannot silently follow a reused PID.
constexpr napi_type_tag processTag = {0x2cb66e1a19f94128ULL, 0x9904750d2b614ddbULL};

napi_value watchProcess(const Args& args) {
  uint32_t pid;
  check(napi_get_value_uint32(args.env, args.values[0], &pid));
  require(pid != 0);
  auto handle = std::make_unique<Handle>(OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid));
  if (!*handle) fail();
  require(processSid(handle->get()) == currentSid() && WaitForSingleObject(handle->get(), 0) == WAIT_TIMEOUT);
  napi_value value;
  check(napi_create_external(args.env, handle.get(), [](napi_env, void* data, void*) {
    delete static_cast<Handle*>(data);
  }, nullptr, &value));
  handle.release();
  check(napi_type_tag_object(args.env, value, &processTag));
  return value;
}

napi_value processExited(const Args& args) {
  bool tagged = false;
  check(napi_check_object_type_tag(args.env, args.values[0], &processTag, &tagged));
  require(tagged);
  void* ptr = nullptr;
  check(napi_get_value_external(args.env, args.values[0], &ptr));
  auto& handle = *static_cast<Handle*>(ptr);
  if (args.flag(1)) { handle.reset(); return nullptr; }
  require(handle != nullptr);
  const DWORD result = WaitForSingleObject(handle.get(), 0);
  if (result == WAIT_FAILED) fail();
  require(result == WAIT_OBJECT_0 || result == WAIT_TIMEOUT);
  napi_value out;
  check(napi_get_boolean(args.env, result == WAIT_OBJECT_0, &out));
  return out;
}

enum class Action { accept, read, write };

// A Win32 pool wait wakes JS once per completed I/O. Idle listeners do not
// occupy a libuv worker, a polling timer or a dedicated helper process.
struct Operation {
  Ref pipe;
  Action action;
  OVERLAPPED overlapped{};
  Handle event{CreateEventW(nullptr, TRUE, FALSE, nullptr)};
  PTP_WAIT wait{};
  napi_threadsafe_function completion{};
  napi_deferred deferred{};
  std::vector<BYTE> bytes;
  DWORD failure{}, count{};
  bool pending = false;
  Operation(Ref p, Action a) : pipe(std::move(p)), action(a) {
    if (!event) fail();
    overlapped.hEvent = event.get();
    wait = CreateThreadpoolWait(ready, this, nullptr);
    if (!wait) fail();
  }
  ~Operation() { CloseThreadpoolWait(wait); }
  static void CALLBACK ready(PTP_CALLBACK_INSTANCE, void* data, PTP_WAIT, TP_WAIT_RESULT) noexcept {
    auto& op = *static_cast<Operation*>(data);
    napi_call_threadsafe_function(op.completion, nullptr, napi_tsfn_nonblocking);
  }
  void settle(bool abort) noexcept {
    SetThreadpoolWait(wait, nullptr, nullptr);
    WaitForThreadpoolWaitCallbacks(wait, TRUE);
    if (pending) {
      if (abort) CancelIoEx(pipe->handle.get(), &overlapped);
      if (!GetOverlappedResult(pipe->handle.get(), &overlapped, &count, TRUE)) failure = GetLastError();
      pending = false;
    }
    if (action == Action::write) pipe->writing = false;
    else pipe->reading = false;
  }
  static void teardown(void* data) noexcept {
    auto& op = *static_cast<Operation*>(data);
    op.settle(true);
    op.pipe.reset();
    napi_release_threadsafe_function(op.completion, napi_tsfn_abort);
  }
  napi_value result(napi_env env) {
    if (pipe->closing) fail(ERROR_OPERATION_ABORTED);
    if (failure) fail(failure);
    if (action == Action::accept) {
      pipe->accepting = false;
      return number(env, 0);
    }
    if (action == Action::write) {
      require(count == bytes.size());
      return number(env, count);
    }
    DWORD pid = 0;
    if (pipe->server && !pipe->authenticated) {
      require(count > 0);
      pid = authenticateClient(pipe->handle.get());
      pipe->authenticated = true;
    }
    napi_value out, buffer;
    check(napi_create_object(env, &out));
    check(napi_create_buffer_copy(env, count, bytes.data(), nullptr, &buffer));
    check(napi_set_named_property(env, out, "bytes", buffer));
    if (pid) check(napi_set_named_property(env, out, "peerPid", number(env, pid)));
    return out;
  }
  static void deliver(napi_env env, napi_value, void* context, void*) noexcept {
    if (!env) return;
    auto& op = *static_cast<Operation*>(context);
    napi_remove_env_cleanup_hook(env, teardown, context);
    op.settle(false);
    DWORD code = 0;
    try { check(napi_resolve_deferred(env, op.deferred, op.result(env))); }
    catch (const std::system_error& e) { code = e.code().value(); }
    catch (...) { code = ERROR_GEN_FAILURE; }
    if (code) {
      try { napi_reject_deferred(env, op.deferred, error(env, code)); }
      catch (...) { napi_throw_error(env, nullptr, "Windows pipe result unavailable"); }
    }
    op.pipe.reset();
    napi_release_threadsafe_function(op.completion, napi_tsfn_release);
  }
  void begin() noexcept {
    BOOL ok;
    HANDLE h = pipe->handle.get();
    if (action == Action::write) {
      pipe->writing = true;
      ok = WriteFile(h, bytes.data(), static_cast<DWORD>(bytes.size()), &count, &overlapped);
    } else {
      pipe->reading = true;
      ok = action == Action::accept ? ConnectNamedPipe(h, &overlapped)
        : ReadFile(h, bytes.data(), static_cast<DWORD>(bytes.size()), &count, &overlapped);
    }
    if (!ok) {
      failure = GetLastError();
      if (failure == ERROR_IO_PENDING) {
        pending = true;
        failure = 0;
        SetThreadpoolWait(wait, event.get(), nullptr);
        return;
      }
      if (action == Action::accept && failure == ERROR_PIPE_CONNECTED) failure = 0;
    }
    napi_call_threadsafe_function(completion, nullptr, napi_tsfn_nonblocking);
  }
};

template<Action action>
napi_value start(const Args& args) {
  auto pipe = endpoint(args);
  require(pipe->accepting == (action == Action::accept));
  require(action == Action::write ? !pipe->writing && (!pipe->server || pipe->authenticated) : !pipe->reading);
  auto op = std::make_unique<Operation>(std::move(pipe), action);
  if (action == Action::write) {
    void* data;
    size_t length;
    check(napi_get_buffer_info(args.env, args.values[1], &data, &length));
    require(length > 0 && length <= limit);
    const auto bytes = static_cast<const BYTE*>(data);
    op->bytes.assign(bytes, bytes + length);
  } else if (action == Action::read) {
    op->bytes.resize(op->pipe->server && !op->pipe->authenticated ? 1 : 65536);
  }
  napi_value promise;
  check(napi_create_promise(args.env, &op->deferred, &promise));
  check(napi_create_threadsafe_function(args.env, nullptr, nullptr, string(args.env, "ivoraige.pipe"), 1, 1,
    op.get(), [](napi_env, void* ptr, void*) { delete static_cast<Operation*>(ptr); },
    op.get(), Operation::deliver, &op->completion));
  auto raw = op.release();
  // Installed last, so environment teardown joins the OS wait before the
  // threadsafe function can be finalized, including forced Worker termination.
  if (napi_add_env_cleanup_hook(args.env, Operation::teardown, raw) != napi_ok) {
    napi_release_threadsafe_function(raw->completion, napi_tsfn_abort);
    fail(ERROR_OPERATION_ABORTED);
  }
  raw->begin();
  return promise;
}

// The session hint follows the spelling rules of each parent. Query only
// directory attributes, without creating either a leaf or a case probe.
napi_value directoryCaseSensitive(const Args& args) {
  namespace fs = ivoraige::win::private_files;
  const fs::Path path(args.wide(0), true);
  require(path.rootLength == 7 && GetDriveTypeW(path.name.substr(0, 7).c_str()) != DRIVE_REMOTE);
  Handle parent(CreateFileW(path.name.c_str(), FILE_READ_ATTRIBUTES, fs::shareAll, nullptr,
                            OPEN_EXISTING, fs::noFollow, nullptr));
  napi_value result;
  if (parent.get() == INVALID_HANDLE_VALUE) {
    const DWORD error = GetLastError();
    if (!fs::missing(error)) fail(error);
    check(napi_get_undefined(args.env, &result));
    return result;
  }
  FILE_CASE_SENSITIVE_INFO info{};
  if (!GetFileInformationByHandleEx(parent.get(), FileCaseSensitiveInfo, &info, sizeof(info))) {
    const DWORD error = GetLastError();
    if (error != ERROR_INVALID_PARAMETER && error != ERROR_NOT_SUPPORTED && error != ERROR_INVALID_FUNCTION)
      fail(error);
  }
  check(napi_get_boolean(args.env, (info.Flags & FILE_CS_FLAG_CASE_SENSITIVE_DIR) != 0, &result));
  return result;
}

// An existing, local event is only an invalidation hint. No PID, capability,
// task data, command or callback crosses this boundary.
napi_value signalTray(const Args& args) {
  const auto key = args.wide(0);
  require(key.size() == 64 && key.find_first_not_of(L"0123456789abcdef") == key.npos);
  const auto name = L"Local\\ivoraige-tray-changed-" + key;
  Handle event(OpenEventW(EVENT_MODIFY_STATE, FALSE, name.c_str()));
  napi_value signalled;
  check(napi_get_boolean(args.env, event && SetEvent(event.get()), &signalled));
  return signalled;
}

// Only a session-local, fixed preference and a boolean cross this boundary.
// Keep a slow shell (e.g. the Startup folder) off the host event loop.
#pragma comment(lib, "User32.lib")
struct PreferenceWork {
  std::wstring title;
  uint32_t field{};
  bool enabled{};
  DWORD_PTR bits{};
  bool failed{};
  napi_deferred deferred{};
  napi_async_work work{};
  static void execute(napi_env, void* data) noexcept {
    auto& job = *static_cast<PreferenceWork*>(data);
    const auto target = FindWindowW(L"ivoraige.Tray", job.title.c_str());
    if (target) job.failed = !SendMessageTimeoutW(target, WM_APP + 7, job.field, job.enabled,
        SMTO_ABORTIFHUNG | SMTO_BLOCK, 2000, &job.bits) || !job.bits;
  }
  static void complete(napi_env env, napi_status status, void* data) noexcept {
    std::unique_ptr<PreferenceWork> job(static_cast<PreferenceWork*>(data));
    napi_delete_async_work(env, job->work);
    try {
      if (status != napi_ok || job->failed) napi_reject_deferred(env, job->deferred, error(env, ERROR_BUSY));
      else napi_resolve_deferred(env, job->deferred, number(env, static_cast<DWORD>(job->bits)));
    } catch (...) { napi_throw_error(env, nullptr, "Windows tray result unavailable"); }
  }
};

napi_value trayPreferences(const Args& args) {
  auto job = std::make_unique<PreferenceWork>();
  const auto key = args.wide(0);
  require(key.size() == 64 && key.find_first_not_of(L"0123456789abcdef") == key.npos);
  job->title = L"ivoraige-" + key;
  check(napi_get_value_uint32(args.env, args.values[1], &job->field));
  require(job->field == 0 || (job->field >= 12 && job->field <= 20));
  job->enabled = args.flag(2);
  const auto env = args.env;
  napi_value promise;
  check(napi_create_promise(env, &job->deferred, &promise));
  check(napi_create_async_work(env, nullptr, string(env, "ivoraige.tray"), PreferenceWork::execute,
                               PreferenceWork::complete, job.get(), &job->work));
  if (napi_queue_async_work(env, job->work) != napi_ok) {
    napi_delete_async_work(env, job->work);
    fail(ERROR_BUSY);
  }
  job.release();
  return promise;
}

napi_value init(napi_env env, napi_value exports) {
  const napi_property_descriptor methods[] = {
    {"files", nullptr, invoke<files>},
    {"open", nullptr, invoke<openPipe>},
    {"accept", nullptr, invoke<start<Action::accept>>},
    {"read", nullptr, invoke<start<Action::read>>},
    {"write", nullptr, invoke<start<Action::write>>},
    {"close", nullptr, invoke<closePipe>},
    {"directoryCaseSensitive", nullptr, invoke<directoryCaseSensitive>},
    {"trayPreferences", nullptr, invoke<trayPreferences>},
    {"signalTray", nullptr, invoke<signalTray>},
    {"watchProcess", nullptr, invoke<watchProcess>},
    {"processExited", nullptr, invoke<processExited>},
  };
  if (napi_define_properties(env, exports, sizeof(methods) / sizeof(methods[0]), methods) != napi_ok)
    napi_throw_error(env, nullptr, "Cannot initialize Windows host support");
  return exports;
}
} // namespace ivoraige::addon
NAPI_MODULE(ivoraige, ivoraige::addon::init)
