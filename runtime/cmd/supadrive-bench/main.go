package main

import (
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"math/rand"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"text/tabwriter"
	"time"
)

type phaseResult struct {
	Phase     string  `json:"phase"`
	Files     int     `json:"files"`
	Threads   int     `json:"threads"`
	SizeBytes int     `json:"sizeBytes"`
	ElapsedMs float64 `json:"elapsedMs"`
	OpsPerSec float64 `json:"opsPerSec"`
	MiBPerSec float64 `json:"mibPerSec"`
	P50Ms     float64 `json:"p50Ms"`
	P95Ms     float64 `json:"p95Ms"`
	P99Ms     float64 `json:"p99Ms"`
}

type report struct {
	Dir     string        `json:"dir"`
	Files   int           `json:"files"`
	Threads int           `json:"threads"`
	Size    int           `json:"sizeBytes"`
	Phases  []phaseResult `json:"phases"`
}

func main() {
	dir := flag.String("dir", "", "target directory to benchmark")
	files := flag.Int("files", 200, "number of files per phase")
	threads := flag.Int("threads", 8, "number of concurrent workers")
	size := flag.Int("size", 4096, "file size in bytes")
	jsonOut := flag.Bool("json", false, "output JSON")
	keep := flag.Bool("keep", false, "keep temporary benchmark directory")
	flag.Parse()

	if *dir == "" {
		fmt.Fprintln(os.Stderr, "supadrive-bench: --dir is required")
		os.Exit(1)
	}
	rep, err := runBench(*dir, *files, *threads, *size, *keep)
	if err != nil {
		fmt.Fprintf(os.Stderr, "supadrive-bench: %v\n", err)
		os.Exit(1)
	}
	if *jsonOut {
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		if err := enc.Encode(rep); err != nil {
			fmt.Fprintf(os.Stderr, "supadrive-bench: %v\n", err)
			os.Exit(1)
		}
		return
	}
	printTable(os.Stdout, rep)
}

func runBench(baseDir string, files, threads, size int, keep bool) (*report, error) {
	if files <= 0 {
		return nil, fmt.Errorf("--files must be > 0")
	}
	if threads <= 0 {
		return nil, fmt.Errorf("--threads must be > 0")
	}
	if size < 0 {
		return nil, fmt.Errorf("--size must be >= 0")
	}

	workDir, err := os.MkdirTemp(baseDir, "supadrive-bench-*")
	if err != nil {
		return nil, err
	}
	if !keep {
		defer os.RemoveAll(workDir)
	}

	payload := bytes.Repeat([]byte("S"), size)
	asyncDir := filepath.Join(workDir, "async")
	durableDir := filepath.Join(workDir, "durable")
	if err := os.MkdirAll(asyncDir, 0o755); err != nil {
		return nil, err
	}
	if err := os.MkdirAll(durableDir, 0o755); err != nil {
		return nil, err
	}

	asyncRes, err := runPhase("create_async", files, threads, size, func(i int) error {
		p := filepath.Join(asyncDir, fmt.Sprintf("f-%06d.bin", i))
		f, err := os.OpenFile(p, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
		if err != nil {
			return err
		}
		if _, err := f.Write(payload); err != nil {
			_ = f.Close()
			return err
		}
		return f.Close()
	})
	if err != nil {
		return nil, err
	}

	durableRes, err := runPhase("create_fsync", files, threads, size, func(i int) error {
		p := filepath.Join(durableDir, fmt.Sprintf("f-%06d.bin", i))
		f, err := os.OpenFile(p, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
		if err != nil {
			return err
		}
		if _, err := f.Write(payload); err != nil {
			_ = f.Close()
			return err
		}
		if err := f.Sync(); err != nil {
			_ = f.Close()
			return err
		}
		return f.Close()
	})
	if err != nil {
		return nil, err
	}

	seqReadRes, err := runPhase("read_seq", files, threads, size, func(i int) error {
		p := filepath.Join(asyncDir, fmt.Sprintf("f-%06d.bin", i))
		data, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		if len(data) != size {
			return fmt.Errorf("short read for %s: got %d want %d", p, len(data), size)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}

	rng := rand.New(rand.NewSource(42))
	order := rng.Perm(files)
	randReadRes, err := runPhase("read_rand", files, threads, size, func(i int) error {
		idx := order[i]
		p := filepath.Join(asyncDir, fmt.Sprintf("f-%06d.bin", idx))
		data, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		if len(data) != size {
			return fmt.Errorf("short read for %s: got %d want %d", p, len(data), size)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}

	return &report{
		Dir:     baseDir,
		Files:   files,
		Threads: threads,
		Size:    size,
		Phases:  []phaseResult{asyncRes, durableRes, seqReadRes, randReadRes},
	}, nil
}

func runPhase(name string, files, threads, size int, fn func(int) error) (phaseResult, error) {
	latencies := make([]time.Duration, files)
	jobs := make(chan int, files)
	for i := 0; i < files; i++ {
		jobs <- i
	}
	close(jobs)

	var (
		wg       sync.WaitGroup
		errMu    sync.Mutex
		firstErr error
	)
	start := time.Now()
	workerCount := threads
	if workerCount > files {
		workerCount = files
	}
	for w := 0; w < workerCount; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for idx := range jobs {
				t0 := time.Now()
				if err := fn(idx); err != nil {
					errMu.Lock()
					if firstErr == nil {
						firstErr = err
					}
					errMu.Unlock()
					return
				}
				latencies[idx] = time.Since(t0)
			}
		}()
	}
	wg.Wait()
	elapsed := time.Since(start)
	if firstErr != nil {
		return phaseResult{}, fmt.Errorf("%s: %w", name, firstErr)
	}

	sort.Slice(latencies, func(i, j int) bool { return latencies[i] < latencies[j] })
	secs := elapsed.Seconds()
	if secs <= 0 {
		secs = 1e-9
	}
	totalMiB := float64(files*size) / (1024 * 1024)
	return phaseResult{
		Phase:     name,
		Files:     files,
		Threads:   workerCount,
		SizeBytes: size,
		ElapsedMs: secs * 1000,
		OpsPerSec: float64(files) / secs,
		MiBPerSec: totalMiB / secs,
		P50Ms:     percentileMs(latencies, 0.50),
		P95Ms:     percentileMs(latencies, 0.95),
		P99Ms:     percentileMs(latencies, 0.99),
	}, nil
}

func percentileMs(sorted []time.Duration, p float64) float64 {
	if len(sorted) == 0 {
		return 0
	}
	idx := int(float64(len(sorted)-1) * p)
	return float64(sorted[idx]) / float64(time.Millisecond)
}

func printTable(w io.Writer, rep *report) {
	tw := tabwriter.NewWriter(w, 0, 2, 2, ' ', 0)
	_, _ = fmt.Fprintf(tw, "dir=%s files=%d threads=%d size=%d\n", rep.Dir, rep.Files, rep.Threads, rep.Size)
	_, _ = fmt.Fprintln(tw, "PHASE\tELAPSED_MS\tOPS/S\tMIB/S\tP50_MS\tP95_MS\tP99_MS")
	for _, p := range rep.Phases {
		_, _ = fmt.Fprintf(tw, "%s\t%.2f\t%.1f\t%.2f\t%.3f\t%.3f\t%.3f\n",
			p.Phase, p.ElapsedMs, p.OpsPerSec, p.MiBPerSec, p.P50Ms, p.P95Ms, p.P99Ms)
	}
	_ = tw.Flush()
}
