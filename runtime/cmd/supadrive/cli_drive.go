//go:build !supadrive_cgofuse

package main

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"os"
	"slices"
	"strings"
	"text/tabwriter"

	"supadrive/internal/crypto"
	"supadrive/internal/spaceapi"
)

func cmdDrive(args []string, stdout, stderr io.Writer, deps cliDeps) error {
	if len(args) == 0 {
		return fmt.Errorf("drive requires subcommand: regions, keys")
	}
	switch args[0] {
	case "regions":
		fs, cf := newClientFlags("drive regions", stderr, deps)
		if err := parseInterspersed(fs, args[1:]); err != nil {
			return err
		}
		client, err := newClient(cf, deps)
		if err != nil {
			return err
		}
		res, err := client.Regions(context.Background())
		if err != nil {
			return err
		}
		if cf.jsonOut {
			return writeJSON(stdout, res)
		}
		tw := tabwriter.NewWriter(stdout, 0, 2, 2, ' ', 0)
		_, _ = fmt.Fprintln(tw, "REGION\tMULTI-ZONE\tHIGH-PERFORMANCE")
		for _, r := range res.Regions {
			_, _ = fmt.Fprintf(tw, "%s\t%t\t%t\n", r, slices.Contains(res.MultiZoneRegions, r), slices.Contains(res.HighPerformanceRegions, r))
		}
		return tw.Flush()
	case "keys":
		return cmdDriveKeys(args[1:], stdout, stderr, deps)
	default:
		return fmt.Errorf("unknown drive subcommand %q", args[0])
	}
}

func resolveSpaceID(ctx context.Context, cf *commonFlags, client *spaceapi.Client) (string, error) {
	if cf.fileSpaceID != "" {
		return cf.fileSpaceID, nil
	}
	if isAccessKey(cf.key) {
		me, err := client.KeyMe(ctx)
		if err != nil {
			return "", err
		}
		if me.FileSpaceID != "" {
			return me.FileSpaceID, nil
		}
	}
	return "", fmt.Errorf("--space is required")
}

func ownerRecoveryCopy(dir, spaceID string) string {
	return strings.TrimSuffix(crypto.KeystorePath(dir, spaceID), ".json") + ".recovery.json"
}

func loadOwnerRecovery(dir, spaceID, explicit string) (*crypto.RecoveryFile, string, error) {
	path := explicit
	if path == "" {
		path = ownerRecoveryCopy(dir, spaceID)
	}
	rec, err := crypto.LoadRecoveryFile(path)
	if err != nil {
		if explicit == "" && errors.Is(err, os.ErrNotExist) {
			return nil, "", fmt.Errorf("this device has no owner keys for %s; pass --recovery-file", spaceID)
		}
		return nil, "", err
	}
	if rec.FileSpaceID != spaceID {
		return nil, "", fmt.Errorf("recovery file belongs to %s, not %s", rec.FileSpaceID, spaceID)
	}
	return rec, path, nil
}

func cmdDriveKeys(args []string, stdout, stderr io.Writer, deps cliDeps) error {
	if len(args) == 0 {
		return fmt.Errorf("drive keys requires subcommand: init, import, owner, request, requests, grant, revoke, log, rotate-signing")
	}
	sub, rest := args[0], args[1:]
	ctx := context.Background()
	fs, cf := newClientFlags("drive keys "+sub, stderr, deps)
	recoveryFile := fs.String("recovery-file", "", "path to the drive recovery file")
	device := fs.String("device", "", "device fingerprint")
	access := fs.String("access", "", "device access: read or write")
	e2eeKeyRaw := fs.String("e2ee-key", deps.getenv("SUPADRIVE_E2EE_KEY"), "existing base64 drive key to adopt on init")
	if err := parseInterspersed(fs, rest); err != nil {
		return err
	}
	if *access != "" && *access != "read" && *access != "write" {
		return fmt.Errorf("--access must be read or write")
	}
	dir, err := stateDir(deps)
	if err != nil {
		return err
	}

	if sub == "import" {
		if fs.NArg() != 1 {
			return fmt.Errorf("drive keys import requires <recovery-file>")
		}
		rec, err := crypto.LoadRecoveryFile(fs.Arg(0))
		if err != nil {
			return err
		}
		ks, err := crypto.LoadKeystore(dir, rec.FileSpaceID)
		if err != nil {
			return err
		}
		ks.DriveKeyBase64 = rec.DriveKeyBase64
		if err := crypto.SaveKeystore(dir, ks); err != nil {
			return err
		}
		if err := crypto.SaveRecoveryFile(ownerRecoveryCopy(dir, rec.FileSpaceID), rec); err != nil {
			return err
		}
		if cf.jsonOut {
			return writeJSON(stdout, map[string]any{"imported": true, "fileSpaceID": rec.FileSpaceID, "ownerFingerprint": rec.OwnerFingerprint})
		}
		_, _ = fmt.Fprintf(stdout, "imported drive key for %s\n", rec.FileSpaceID)
		return nil
	}

	client, err := newClient(cf, deps)
	if err != nil {
		return err
	}
	spaceID, err := resolveSpaceID(ctx, cf, client)
	if err != nil {
		return err
	}

	switch sub {
	case "init":
		if *recoveryFile == "" {
			return fmt.Errorf("drive keys init requires --recovery-file PATH")
		}
		if _, err := os.Stat(*recoveryFile); err == nil {
			return fmt.Errorf("%s already exists; choose a new path", *recoveryFile)
		}
		ks, err := crypto.LoadKeystore(dir, spaceID)
		if err != nil {
			return err
		}
		dev, err := ks.EnsureDevice()
		if err != nil {
			return err
		}
		rec, err := crypto.NewRecoveryFile(spaceID, dev.Fingerprint())
		if err != nil {
			return err
		}
		if strings.TrimSpace(*e2eeKeyRaw) != "" {
			key, err := decodeEncryptionKey(*e2eeKeyRaw)
			if err != nil {
				return fmt.Errorf("invalid --e2ee-key / SUPADRIVE_E2EE_KEY: %w", err)
			}
			rec.DriveKeyBase64 = base64.StdEncoding.EncodeToString(key)
		}
		if err := crypto.SaveRecoveryFile(*recoveryFile, rec); err != nil {
			return err
		}
		state, err := client.InitE2ee(ctx, spaceapi.E2eeInitRequest{OwnerFingerprint: rec.OwnerFingerprint, SigningPublicKey: rec.SigningPublicKeyBase64})
		if err != nil {
			_ = os.Remove(*recoveryFile)
			return err
		}
		ks.DriveKeyBase64 = rec.DriveKeyBase64
		if err := crypto.SaveKeystore(dir, ks); err != nil {
			return err
		}
		if err := crypto.SaveRecoveryFile(ownerRecoveryCopy(dir, spaceID), rec); err != nil {
			return err
		}
		if cf.jsonOut {
			return writeJSON(stdout, map[string]any{"initialized": true, "fileSpaceID": spaceID, "ownerFingerprint": rec.OwnerFingerprint, "signingGeneration": state.SigningGeneration, "recoveryFile": *recoveryFile})
		}
		_, _ = fmt.Fprintf(stdout, "initialized E2EE keys for %s\nowner device: %s\nrecovery file: %s (store it offline; it can decrypt the drive)\n", spaceID, rec.OwnerFingerprint, *recoveryFile)
		return nil

	case "owner":
		state, err := client.E2eeOwner(ctx)
		if err != nil {
			return err
		}
		if cf.jsonOut {
			return writeJSON(stdout, state)
		}
		_, _ = fmt.Fprintf(stdout, "owner device: %s\nsigning generation: %d\n", optionalString(state.OwnerFingerprint, "(not initialized)"), state.SigningGeneration)
		return nil

	case "request":
		ks, err := crypto.LoadKeystore(dir, spaceID)
		if err != nil {
			return err
		}
		dev, err := ks.EnsureDevice()
		if err != nil {
			return err
		}
		if err := crypto.SaveKeystore(dir, ks); err != nil {
			return err
		}
		fp := dev.Fingerprint()
		reqAccess := *access
		if reqAccess == "" {
			reqAccess = "read"
		}
		imported, err := importGrantedKey(ctx, client, dir, ks, dev, fp)
		if err != nil {
			return err
		}
		if !imported {
			if _, err := client.RequestE2eeAccess(ctx, spaceapi.E2eeDeviceRequestInput{DeviceFingerprint: fp, PublicKeyBase64: base64.StdEncoding.EncodeToString(dev.Public), Access: reqAccess}); err != nil {
				return err
			}
		}
		if cf.jsonOut {
			status := "pending"
			if imported {
				status = "granted"
			}
			return writeJSON(stdout, map[string]any{"deviceFingerprint": fp, "status": status, "imported": imported})
		}
		if imported {
			_, _ = fmt.Fprintf(stdout, "access granted for device %s; drive key imported\n", fp)
			return nil
		}
		_, _ = fmt.Fprintf(stdout, "requested %s access for device %s\nask the owner to run: supadrive drive keys grant --device %s\nthen run this command again\n", reqAccess, fp, fp)
		return nil

	case "requests", "log":
		var devices []spaceapi.E2eeDeviceRecord
		if sub == "requests" {
			devices, err = client.ListE2eeRequests(ctx, "pending")
		} else {
			devices, err = client.E2eeLog(ctx)
		}
		if err != nil {
			return err
		}
		for i := range devices {
			devices[i].WrappedDriveKey = nil
		}
		if cf.jsonOut {
			return writeJSON(stdout, map[string]any{"devices": devices})
		}
		tw := tabwriter.NewWriter(stdout, 0, 2, 2, ' ', 0)
		_, _ = fmt.Fprintln(tw, "DEVICE\tSTATUS\tACCESS\tSIGNING\tUPDATED")
		for _, d := range devices {
			_, _ = fmt.Fprintf(tw, "%s\t%s\t%s\t%d\t%s\n", d.DeviceFingerprint, d.Status, d.Access, d.SigningGeneration, d.UpdatedAt)
		}
		return tw.Flush()

	case "grant":
		if *device == "" {
			return fmt.Errorf("drive keys grant requires --device FINGERPRINT")
		}
		rec, _, err := loadOwnerRecovery(dir, spaceID, *recoveryFile)
		if err != nil {
			return err
		}
		driveKey, err := rec.DriveKey()
		if err != nil {
			return err
		}
		signKey, err := rec.SigningKey()
		if err != nil {
			return err
		}
		devices, err := client.ListE2eeRequests(ctx, "")
		if err != nil {
			return err
		}
		var target *spaceapi.E2eeDeviceRecord
		for i := range devices {
			if devices[i].DeviceFingerprint == *device {
				target = &devices[i]
			}
		}
		if target == nil {
			return fmt.Errorf("no access request from device %s", *device)
		}
		pub, err := base64.StdEncoding.DecodeString(target.PublicKeyBase64)
		if err != nil {
			return fmt.Errorf("device %s has an invalid public key", *device)
		}
		if crypto.DeviceFingerprint(pub) != *device {
			return fmt.Errorf("device %s public key does not match its fingerprint", *device)
		}
		wrapped, err := crypto.WrapDriveKeyForDevice(driveKey, pub)
		if err != nil {
			return err
		}
		grantAccess := *access
		if grantAccess == "" {
			grantAccess = target.Access
		}
		if grantAccess == "" {
			grantAccess = "read"
		}
		granted, err := client.GrantE2eeAccess(ctx, spaceapi.E2eeGrantInput{DeviceFingerprint: *device, WrappedDriveKey: crypto.SignGrant(signKey, *device, wrapped), Access: grantAccess})
		if err != nil {
			return err
		}
		granted.WrappedDriveKey = nil
		if cf.jsonOut {
			return writeJSON(stdout, granted)
		}
		_, _ = fmt.Fprintf(stdout, "granted %s access to device %s\n", grantAccess, *device)
		return nil

	case "revoke":
		if *device == "" {
			return fmt.Errorf("drive keys revoke requires --device FINGERPRINT")
		}
		revoked, err := client.RevokeE2eeGrant(ctx, *device)
		if err != nil {
			return err
		}
		revoked.WrappedDriveKey = nil
		if cf.jsonOut {
			return writeJSON(stdout, revoked)
		}
		_, _ = fmt.Fprintf(stdout, "revoked device %s\n", *device)
		return nil

	case "rotate-signing":
		if *recoveryFile == "" {
			return fmt.Errorf("drive keys rotate-signing requires --recovery-file PATH")
		}
		rec, path, err := loadOwnerRecovery(dir, spaceID, *recoveryFile)
		if err != nil {
			return err
		}
		previous := *rec
		devices, err := client.ListE2eeRequests(ctx, "granted")
		if err != nil {
			return err
		}
		if err := crypto.RotateSigningKey(rec); err != nil {
			return err
		}
		signKey, err := rec.SigningKey()
		if err != nil {
			return err
		}
		var rewrapped []spaceapi.E2eeRewrappedGrant
		for _, d := range devices {
			if d.WrappedDriveKey == nil || *d.WrappedDriveKey == "" {
				continue
			}
			wrapped, err := crypto.OpenGrant(previous.SigningPublicKeyBase64, d.DeviceFingerprint, *d.WrappedDriveKey)
			if err != nil {
				return fmt.Errorf("grant for device %s failed verification: %w", d.DeviceFingerprint, err)
			}
			rewrapped = append(rewrapped, spaceapi.E2eeRewrappedGrant{DeviceFingerprint: d.DeviceFingerprint, WrappedDriveKey: crypto.SignGrant(signKey, d.DeviceFingerprint, wrapped)})
		}
		if err := crypto.SaveRecoveryFile(path, rec); err != nil {
			return err
		}
		state, err := client.RotateE2eeSigning(ctx, spaceapi.E2eeRotateSigningInput{SigningPublicKey: rec.SigningPublicKeyBase64, RewrappedGrants: rewrapped})
		if err != nil {
			_ = crypto.SaveRecoveryFile(path, &previous)
			return err
		}
		_ = crypto.SaveRecoveryFile(ownerRecoveryCopy(dir, spaceID), rec)
		if cf.jsonOut {
			return writeJSON(stdout, map[string]any{"fileSpaceID": spaceID, "signingGeneration": state.SigningGeneration, "resignedGrants": len(rewrapped)})
		}
		_, _ = fmt.Fprintf(stdout, "rotated signing key to generation %d and re-signed %d grants\n", state.SigningGeneration, len(rewrapped))
		return nil

	default:
		return fmt.Errorf("unknown drive keys subcommand %q", sub)
	}
}

func importGrantedKey(ctx context.Context, client *spaceapi.Client, dir string, ks *crypto.Keystore, dev *crypto.DeviceKeyPair, fp string) (bool, error) {
	grant, err := client.GetE2eeGrant(ctx, fp)
	if err != nil {
		var apiErr *spaceapi.APIError
		if errors.As(err, &apiErr) && apiErr.StatusCode == 404 {
			return false, nil
		}
		return false, err
	}
	if grant == nil || grant.Status != "granted" || grant.WrappedDriveKey == nil || *grant.WrappedDriveKey == "" {
		return false, nil
	}
	owner, err := client.E2eeOwner(ctx)
	if err != nil {
		return false, err
	}
	if owner.SigningPublicKey == nil {
		return false, fmt.Errorf("drive has no signing key; the owner must run drive keys init")
	}
	wrapped, err := crypto.OpenGrant(*owner.SigningPublicKey, fp, *grant.WrappedDriveKey)
	if err != nil {
		return false, fmt.Errorf("grant signature check failed: %w", err)
	}
	driveKey, err := crypto.UnwrapDriveKeyForDevice(wrapped, dev.Private)
	if err != nil {
		return false, err
	}
	ks.DriveKeyBase64 = base64.StdEncoding.EncodeToString(driveKey)
	return true, crypto.SaveKeystore(dir, ks)
}
