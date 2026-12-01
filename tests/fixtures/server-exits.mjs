// A server's program that ends before it answers, as one whose module won't
// load does: it writes to stderr, then exits 3.
process.stderr.write("what the server last wrote\n");
process.exit(3);
