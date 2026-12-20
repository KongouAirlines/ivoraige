fn main() {
    // Setup and the CLI must run on a clean Windows installation before any
    // optional components exist. Keep the system UCRT, link the VC runtime in.
    static_vcruntime::metabuild();
}
