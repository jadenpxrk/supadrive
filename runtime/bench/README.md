# Supadrive runtime benchmarks

These benchmarks measure real filesystem performance on a target directory. Run them on a Linux host against a local disk directory, a control-plane Supadrive mount, or a direct-to-S3 mount (`--sync-mode memory` or `--sync-mode durable`) for comparison.

## Small-file throughput

```sh
go -C runtime run ./cmd/supadrive-bench --dir /mnt/space --files 200 --threads 8 --size 4096
go -C runtime run ./cmd/supadrive-bench --dir /mnt/space --files 200 --threads 8 --size 4096 --json
```

The harness reports four separate phases so durability trade-offs stay explicit:

- `create_async`: open, write, and close (writeback acceptance).
- `create_fsync`: open, write, `fsync`, and close (durable commit).
- `read_seq`: sequential read of created files.
- `read_rand`: pseudo-random read order across created files.

## Compile benchmark

```sh
chmod +x runtime/bench/compile-bench.sh
./runtime/bench/compile-bench.sh /mnt/space 20
```

The script generates a temporary multi-package Go module inside the target directory, runs `go build`, prints measured wall-clock seconds, and removes the temporary directory.
