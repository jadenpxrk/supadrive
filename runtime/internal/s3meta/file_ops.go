package s3meta

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"

	"github.com/google/uuid"

	"supadrive/internal/spaceapi"
)

type fileSpec struct {
	objectKey    string
	sizeBytes    uint64
	contentType  string
	mode         *uint32
	mkdirs       bool
	sha256       string
	slabOffset   *int64
	slabLength   *int64
	encrypted    bool
	encryptionIV string
	dekVersion   *int
	overwrite    bool
}

func (tx *stateTx) putFileOp(segs []string, spec fileSpec) (*spaceapi.FileSpaceItem, error) {
	if len(segs) == 0 {
		return nil, apiErr(400, "invalid_path", "cannot write to root")
	}
	parentID, err := tx.ensureParent(segs[:len(segs)-1], spec.mkdirs, nil)
	if err != nil {
		return nil, err
	}
	name := segs[len(segs)-1]
	existing := tx.getChild(parentID, name)
	ct := spec.contentType
	if ct == "" {
		ct = "application/octet-stream"
	}
	sz := spec.sizeBytes
	if existing != nil {
		if existing.Kind == "folder" {
			return nil, apiErr(409, "resource_conflict", fmt.Sprintf("%q is a directory", formatPath(segs)))
		}
		if !spec.overwrite {
			return nil, apiErr(409, "filename_collision", fmt.Sprintf("%q already exists", formatPath(segs)))
		}
		updated := cloneItem(existing)
		updated.Name = name
		updated.Kind = "file"
		updated.LinkTarget = ""
		updated.ObjectKey = spec.objectKey
		updated.SizeBytes = &sz
		updated.ContentType = ct
		updated.ContentSha256 = spec.sha256
		updated.SlabOffset = clonePtr(spec.slabOffset)
		updated.SlabLength = clonePtr(spec.slabLength)
		updated.Encrypted = spec.encrypted
		updated.EncryptionIV = spec.encryptionIV
		updated.DekVersion = clonePtr(spec.dekVersion)
		if spec.mode != nil {
			updated.Mode = modeOrDefault(spec.mode, 0o644)
		}
		updated.Version = tx.nextItemVersion(updated.ID)
		updated.ModifiedAt = tx.now
		tx.putItem(updated)
		tx.propagateHardlinkContent(updated)
		return updated, nil
	}
	it := &spaceapi.FileSpaceItem{
		ID:            uuid.NewString(),
		FileSpaceID:   tx.fileSpaceID,
		BranchID:      tx.branchID,
		ParentItemID:  parentPtr(parentID),
		Kind:          "file",
		Name:          name,
		Mode:          modeOrDefault(spec.mode, 0o644),
		Version:       1,
		SizeBytes:     &sz,
		ContentType:   ct,
		ModifiedAt:    tx.now,
		ObjectKey:     spec.objectKey,
		ContentSha256: spec.sha256,
		SlabOffset:    clonePtr(spec.slabOffset),
		SlabLength:    clonePtr(spec.slabLength),
		Encrypted:     spec.encrypted,
		EncryptionIV:  spec.encryptionIV,
		DekVersion:    clonePtr(spec.dekVersion),
		InodeID:       uuid.NewString(),
	}
	tx.putItem(it)
	return it, nil
}

func (tx *stateTx) propagateHardlinkContent(src *spaceapi.FileSpaceItem) {
	if src.Kind != "file" || src.InodeID == "" {
		return
	}
	siblings := tx.siblingInodes(src.InodeID)
	for _, sib := range siblings {
		if sib == nil || sib.ID == src.ID {
			continue
		}
		cp := cloneItem(sib)
		cp.ObjectKey = src.ObjectKey
		cp.ObjectETag = src.ObjectETag
		cp.ObjectVersionID = src.ObjectVersionID
		cp.SizeBytes = clonePtr(src.SizeBytes)
		cp.ContentType = src.ContentType
		cp.ContentSha256 = src.ContentSha256
		cp.SlabOffset = clonePtr(src.SlabOffset)
		cp.SlabLength = clonePtr(src.SlabLength)
		cp.Encrypted = src.Encrypted
		cp.EncryptionIV = src.EncryptionIV
		cp.DekVersion = clonePtr(src.DekVersion)
		cp.Mode = clonePtr(src.Mode)
		cp.Version = tx.nextItemVersion(cp.ID)
		cp.ModifiedAt = tx.now
		tx.putItem(cp)
	}
}

func (b *Backend) PutContent(ctx context.Context, path, branch string, body io.Reader, contentType string, mode *uint32, mkdirs bool) (*spaceapi.CommitResult, error) {
	return b.WriteContent(ctx, path, branch, body, spaceapi.WriteContentOptions{
		ContentType: contentType,
		Mode:        mode,
		Mkdirs:      mkdirs,
	})
}

func (b *Backend) WriteContent(ctx context.Context, path, branch string, body io.Reader, opts spaceapi.WriteContentOptions) (*spaceapi.CommitResult, error) {
	segs, err := parsePathSegments(path)
	if err != nil {
		return nil, err
	}
	if len(segs) == 0 {
		return nil, apiErr(400, "invalid_path", "cannot write to root")
	}
	var payload []byte
	if body != nil {
		payload, err = io.ReadAll(body)
		if err != nil {
			return nil, err
		}
	}
	branchID := normBranch(branch)
	overwrite := true
	if opts.Overwrite != nil {
		overwrite = *opts.Overwrite
	}
	ct := opts.ContentType
	if ct == "" {
		ct = "application/octet-stream"
	}

	if opts.Offset != nil {
		if *opts.Offset < 0 {
			return nil, apiErr(400, "invalid_offset", "offset must be non-negative")
		}
		var baseBytes []byte
		stat, statErr := b.Stat(ctx, formatPath(segs), branchID)
		if statErr == nil {
			if stat.Item.Kind == "folder" {
				return nil, apiErr(409, "resource_conflict", fmt.Sprintf("%q is a directory", formatPath(segs)))
			}
			if stat.Item.ObjectKey != "" {
				if stat.Item.SlabOffset != nil && stat.Item.SlabLength != nil {
					baseBytes, err = b.store.GetRange(ctx, stat.Item.ObjectKey, *stat.Item.SlabOffset, *stat.Item.SlabLength)
				} else {
					baseBytes, _, err = b.store.Get(ctx, stat.Item.ObjectKey)
				}
				if err != nil && !errors.Is(err, ErrNotFound) {
					return nil, err
				}
			}
		} else {
			var ae *spaceapi.APIError
			if !errors.As(statErr, &ae) || ae.StatusCode != 404 {
				return nil, statErr
			}
		}
		off := int(*opts.Offset)
		needed := off + len(payload)
		if needed > len(baseBytes) {
			grown := make([]byte, needed)
			copy(grown, baseBytes)
			baseBytes = grown
		}
		copy(baseBytes[off:], payload)
		payload = baseBytes
	}

	objKey, shaHex, err := b.uploadBytes(ctx, payload, ct)
	if err != nil {
		return nil, err
	}

	return b.commitItem(ctx, branchID, true, func(tx *stateTx) (*spaceapi.FileSpaceItem, error) {
		return tx.putFileOp(segs, fileSpec{
			objectKey:   objKey,
			sizeBytes:   uint64(len(payload)),
			contentType: ct,
			mode:        opts.Mode,
			mkdirs:      opts.Mkdirs,
			sha256:      shaHex,
			overwrite:   overwrite,
		})
	})
}

func (tx *stateTx) mkdirOp(segs []string, parents bool, mode *uint32) (*spaceapi.FileSpaceItem, error) {
	if len(segs) == 0 {
		r := syntheticRoot(tx.fileSpaceID, tx.branchID, tx.rev)
		return &r, nil
	}
	parentID, err := tx.ensureParent(segs[:len(segs)-1], parents, nil)
	if err != nil {
		return nil, err
	}
	name := segs[len(segs)-1]
	existing := tx.getChild(parentID, name)
	if existing != nil {
		if existing.Kind == "folder" && parents {
			return existing, nil
		}
		return nil, apiErr(409, "filename_collision", fmt.Sprintf("%q already exists", formatPath(segs)))
	}
	folder := &spaceapi.FileSpaceItem{
		ID:           uuid.NewString(),
		FileSpaceID:  tx.fileSpaceID,
		BranchID:     tx.branchID,
		ParentItemID: parentPtr(parentID),
		Kind:         "folder",
		Name:         name,
		Mode:         modeOrDefault(mode, 0o755),
		Version:      1,
		ModifiedAt:   tx.now,
	}
	tx.putItem(folder)
	return folder, nil
}

func (b *Backend) Mkdir(ctx context.Context, path, branch string, parents bool, mode *uint32) (*spaceapi.CommitResult, error) {
	segs, err := parsePathSegments(path)
	if err != nil {
		return nil, err
	}
	return b.commitItem(ctx, branch, false, func(tx *stateTx) (*spaceapi.FileSpaceItem, error) {
		return tx.mkdirOp(segs, parents, mode)
	})
}

func (tx *stateTx) symlinkOp(segs []string, target string, parents bool, mode *uint32) (*spaceapi.FileSpaceItem, error) {
	if len(segs) == 0 {
		return nil, apiErr(400, "invalid_path", "cannot symlink root")
	}
	parentID, err := tx.ensureParent(segs[:len(segs)-1], parents, nil)
	if err != nil {
		return nil, err
	}
	name := segs[len(segs)-1]
	if existing := tx.getChild(parentID, name); existing != nil {
		return nil, apiErr(409, "filename_collision", fmt.Sprintf("%q already exists", formatPath(segs)))
	}
	sz := uint64(len(target))
	it := &spaceapi.FileSpaceItem{
		ID:           uuid.NewString(),
		FileSpaceID:  tx.fileSpaceID,
		BranchID:     tx.branchID,
		ParentItemID: parentPtr(parentID),
		Kind:         "symlink",
		Name:         name,
		Mode:         modeOrDefault(mode, 0o777),
		LinkTarget:   target,
		SizeBytes:    &sz,
		Version:      1,
		ModifiedAt:   tx.now,
	}
	tx.putItem(it)
	return it, nil
}

func (b *Backend) Symlink(ctx context.Context, path, target, branch string, parents bool, mode *uint32) (*spaceapi.CommitResult, error) {
	segs, err := parsePathSegments(path)
	if err != nil {
		return nil, err
	}
	return b.commitItem(ctx, branch, false, func(tx *stateTx) (*spaceapi.FileSpaceItem, error) {
		return tx.symlinkOp(segs, target, parents, mode)
	})
}

func (tx *stateTx) linkOp(targetSegs, linkSegs []string) (*spaceapi.FileSpaceItem, error) {
	if len(linkSegs) == 0 {
		return nil, apiErr(400, "invalid_path", "cannot hardlink root")
	}
	target, err := tx.resolvePath(targetSegs)
	if err != nil {
		return nil, err
	}
	if target.Kind != "file" {
		return nil, apiErr(400, "is_a_directory", "hard links are only supported for files")
	}
	parentID, err := tx.ensureParent(linkSegs[:len(linkSegs)-1], false, nil)
	if err != nil {
		return nil, err
	}
	name := linkSegs[len(linkSegs)-1]
	if existing := tx.getChild(parentID, name); existing != nil {
		return nil, apiErr(409, "filename_collision", fmt.Sprintf("%q already exists", formatPath(linkSegs)))
	}
	inodeID := target.InodeID
	if inodeID == "" {
		inodeID = uuid.NewString()
		tCopy := cloneItem(target)
		tCopy.InodeID = inodeID
		tCopy.Version = tx.nextItemVersion(tCopy.ID)
		tCopy.ModifiedAt = tx.now
		tx.putItem(tCopy)
		target = tCopy
	}
	linkItem := cloneItem(target)
	linkItem.ID = uuid.NewString()
	linkItem.ParentItemID = parentPtr(parentID)
	linkItem.Name = name
	linkItem.Version = 1
	linkItem.ModifiedAt = tx.now
	linkItem.InodeID = inodeID
	tx.putItem(linkItem)
	return linkItem, nil
}

func (b *Backend) Link(ctx context.Context, targetPath, linkPath, branch string) (*spaceapi.CommitResult, error) {
	targetSegs, err := parsePathSegments(targetPath)
	if err != nil {
		return nil, err
	}
	linkSegs, err := parsePathSegments(linkPath)
	if err != nil {
		return nil, err
	}
	return b.commitItem(ctx, branch, true, func(tx *stateTx) (*spaceapi.FileSpaceItem, error) {
		return tx.linkOp(targetSegs, linkSegs)
	})
}

func (tx *stateTx) renameOp(fromSegs, toSegs []string, replace bool) (*spaceapi.FileSpaceItem, error) {
	if len(fromSegs) == 0 || len(toSegs) == 0 {
		return nil, apiErr(400, "invalid_path", "cannot rename root")
	}
	src, err := tx.resolvePath(fromSegs)
	if err != nil {
		return nil, err
	}
	dstParentID, err := tx.ensureParent(toSegs[:len(toSegs)-1], false, nil)
	if err != nil {
		return nil, err
	}
	if src.Kind == "folder" && tx.isDescendant(dstParentID, src.ID) {
		return nil, apiErr(400, "invalid_path", "cannot move directory into itself")
	}
	dstName := toSegs[len(toSegs)-1]
	existing := tx.getChild(dstParentID, dstName)
	if existing != nil && existing.ID != src.ID {
		if !replace {
			return nil, apiErr(409, "filename_collision", fmt.Sprintf("%q already exists", formatPath(toSegs)))
		}
		if (src.Kind == "folder") != (existing.Kind == "folder") {
			return nil, apiErr(409, "resource_conflict", "cannot replace directory with non-directory or vice versa")
		}
		if existing.Kind == "folder" && len(tx.listChildren(existing.ID)) > 0 {
			return nil, apiErr(409, "directory_not_empty", fmt.Sprintf("%q is not empty", formatPath(toSegs)))
		}
		tx.deleteItem(existing.ID)
	}
	moved := cloneItem(src)
	moved.ParentItemID = parentPtr(dstParentID)
	moved.Name = dstName
	moved.Version = tx.nextItemVersion(moved.ID)
	moved.ModifiedAt = tx.now
	tx.putItem(moved)
	return moved, nil
}

func (b *Backend) Rename(ctx context.Context, fromPath, toPath, branch string, replace bool) (*spaceapi.CommitResult, error) {
	fromSegs, err := parsePathSegments(fromPath)
	if err != nil {
		return nil, err
	}
	toSegs, err := parsePathSegments(toPath)
	if err != nil {
		return nil, err
	}
	return b.commitItem(ctx, branch, true, func(tx *stateTx) (*spaceapi.FileSpaceItem, error) {
		return tx.renameOp(fromSegs, toSegs, replace)
	})
}

func (tx *stateTx) deleteOp(segs []string, recursive bool) (string, int, error) {
	if len(segs) == 0 {
		return "", 0, apiErr(400, "invalid_path", "cannot delete root")
	}
	target, err := tx.resolvePath(segs)
	if err != nil {
		return "", 0, err
	}
	count := 0
	if target.Kind == "folder" {
		children := tx.listChildren(target.ID)
		if len(children) > 0 && !recursive {
			return "", 0, apiErr(409, "directory_not_empty", fmt.Sprintf("%q is not empty", formatPath(segs)))
		}
		if recursive {
			desc := tx.collectDescendants(target.ID)
			for _, id := range desc {
				tx.deleteItem(id)
				count++
			}
		}
	}
	tx.deleteItem(target.ID)
	count++
	return target.ID, count, nil
}

func (b *Backend) Delete(ctx context.Context, path, branch string, recursive bool) (*spaceapi.DeleteResponse, error) {
	segs, err := parsePathSegments(path)
	if err != nil {
		return nil, err
	}
	var itemID string
	var count int
	rev, err := b.commit(ctx, branch, func(tx *stateTx) error {
		var err error
		itemID, count, err = tx.deleteOp(segs, recursive)
		return err
	})
	if err != nil {
		return nil, err
	}
	return &spaceapi.DeleteResponse{
		Status:       "ok",
		Revision:     rev,
		DeletedCount: count,
		ItemID:       itemID,
	}, nil
}

func (tx *stateTx) chmodOp(segs []string, mode *uint32) (*spaceapi.FileSpaceItem, error) {
	if len(segs) == 0 {
		r := syntheticRoot(tx.fileSpaceID, tx.branchID, tx.rev)
		return &r, nil
	}
	target, err := tx.resolvePath(segs)
	if err != nil {
		return nil, err
	}
	updated := cloneItem(target)
	if mode != nil {
		updated.Mode = modeOrDefault(mode, 0)
	}
	updated.Version = tx.nextItemVersion(updated.ID)
	updated.ModifiedAt = tx.now
	tx.putItem(updated)
	tx.propagateHardlinkContent(updated)
	return updated, nil
}

type preparedInline struct {
	objectKey string
	sizeBytes uint64
	sha256    string
}

func (b *Backend) Batch(ctx context.Context, branch string, ops []spaceapi.BatchOperation) (*spaceapi.BatchResponse, error) {
	if len(ops) == 0 {
		if err := b.sync(ctx); err != nil {
			return nil, err
		}
		b.mu.RLock()
		rev := b.state.Revision
		b.mu.RUnlock()
		return &spaceapi.BatchResponse{Revision: rev, Results: []spaceapi.BatchOpResult{}}, nil
	}

	inlines := make(map[int]preparedInline)
	for i, op := range ops {
		if op.Op != "put_inline" {
			continue
		}
		var data []byte
		if op.ContentBase64 != nil && *op.ContentBase64 != "" {
			var err error
			data, err = base64.StdEncoding.DecodeString(*op.ContentBase64)
			if err != nil {
				return nil, apiErr(400, "invalid_content", "invalid base64 content")
			}
		}
		objKey, shaHex, err := b.uploadBytes(ctx, data, op.ContentType)
		if err != nil {
			return nil, err
		}
		inlines[i] = preparedInline{
			objectKey: objKey,
			sizeBytes: uint64(len(data)),
			sha256:    shaHex,
		}
	}

	var results []spaceapi.BatchOpResult
	rev, err := b.commit(ctx, branch, func(tx *stateTx) error {
		results = make([]spaceapi.BatchOpResult, 0, len(ops))
		for i, op := range ops {
			res := spaceapi.BatchOpResult{Op: op.Op, Status: "ok", Revision: tx.rev}
			var segs []string
			if op.Op != "rename" {
				var err error
				segs, err = parsePathSegments(op.Path)
				if err != nil {
					return err
				}
			}
			var it *spaceapi.FileSpaceItem
			withNlink := true
			var err error
			switch op.Op {
			case "mkdir":
				it, err = tx.mkdirOp(segs, op.Parents, op.Mode)
				withNlink = false
			case "symlink":
				it, err = tx.symlinkOp(segs, op.Target, op.Parents, op.Mode)
				withNlink = false
			case "rename":
				fromSegs, ferr := parsePathSegments(op.FromPath)
				if ferr != nil {
					return ferr
				}
				toSegs, terr := parsePathSegments(op.ToPath)
				if terr != nil {
					return terr
				}
				it, err = tx.renameOp(fromSegs, toSegs, op.Replace)
			case "delete":
				res.ItemID, res.DeletedCount, err = tx.deleteOp(segs, op.Recursive)
			case "chmod":
				it, err = tx.chmodOp(segs, op.Mode)
			case "put_inline":
				prep := inlines[i]
				it, err = tx.putFileOp(segs, fileSpec{
					objectKey:   prep.objectKey,
					sizeBytes:   prep.sizeBytes,
					contentType: op.ContentType,
					mode:        op.Mode,
					mkdirs:      op.Mkdirs,
					sha256:      prep.sha256,
					overwrite:   true,
				})
			case "put_slab_ref":
				if op.SlabObjectKey == "" {
					return apiErr(400, "invalid_slab", "slabObjectKey is required")
				}
				var sz uint64
				if op.SizeBytes != nil && *op.SizeBytes > 0 {
					sz = uint64(*op.SizeBytes)
				} else if op.Length != nil && *op.Length > 0 {
					sz = uint64(*op.Length)
				}
				it, err = tx.putFileOp(segs, fileSpec{
					objectKey:    op.SlabObjectKey,
					sizeBytes:    sz,
					contentType:  op.ContentType,
					mode:         op.Mode,
					mkdirs:       op.Mkdirs,
					sha256:       op.ContentSha256,
					slabOffset:   op.Offset,
					slabLength:   op.Length,
					encrypted:    op.Encrypted,
					encryptionIV: op.EncryptionIV,
					dekVersion:   op.DekVersion,
					overwrite:    true,
				})
			default:
				return apiErr(400, "unsupported_op", fmt.Sprintf("unsupported batch op %q", op.Op))
			}
			if err != nil {
				return err
			}
			if it != nil {
				cp := *cloneItem(it)
				if withNlink {
					cp.Nlink = tx.nlinkOf(it)
				}
				res.Item = &cp
				res.ItemID = cp.ID
			}
			results = append(results, res)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	for i := range results {
		results[i].Revision = rev
	}
	return &spaceapi.BatchResponse{
		Revision: rev,
		Results:  results,
	}, nil
}
