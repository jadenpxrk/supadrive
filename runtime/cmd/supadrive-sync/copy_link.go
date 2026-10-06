package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"supadrive/internal/pincache"
)

type copyLinkPoster struct {
	config storageGrantConfig
	client *http.Client
}

func newCopyLinkPoster(config storageGrantConfig) *copyLinkPoster {
	return &copyLinkPoster{config: config, client: &http.Client{Timeout: 30 * time.Second}}
}

func resolveNamespaceItemID(namespace fsNamespace, relPath string) (string, bool) {
	target := pincache.NormalizePath(relPath)
	for _, file := range namespace.Files {
		if pincache.NormalizePath(file.Path) == target && file.FileID != "" {
			return file.FileID, true
		}
	}
	for _, directory := range namespace.Directories {
		if pincache.NormalizePath(directory.Path) == target && directory.ItemID != "" {
			return directory.ItemID, true
		}
	}
	return "", false
}

func copyLinkRequestURL(baseURL, teamID, workspaceID, fileSpaceID, itemID string) string {
	return fmt.Sprintf("%s/v1/teams/%s/workspaces/%s/file-spaces/%s/items/%s/links",
		strings.TrimRight(baseURL, "/"),
		url.PathEscape(teamID), url.PathEscape(workspaceID), url.PathEscape(fileSpaceID), url.PathEscape(itemID))
}

func (poster *copyLinkPoster) copyLink(ctx context.Context, namespacePath, relPath string) error {
	namespace, err := readNamespace(namespacePath)
	if err != nil {
		return fmt.Errorf("copy-link namespace: %w", err)
	}
	itemID, ok := resolveNamespaceItemID(namespace, relPath)
	if !ok {
		return fmt.Errorf("copy-link path %q is not in the namespace", relPath)
	}
	token, err := supadriveSessionToken(poster.config.DeviceID)
	if err != nil {
		return err
	}
	endpoint := copyLinkRequestURL(poster.config.BaseURL, poster.config.TeamID, poster.config.WorkspaceID, poster.config.FileSpaceID, itemID)
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader([]byte("{}")))
	if err != nil {
		return err
	}
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Authorization", "Bearer "+token)
	response, err := poster.client.Do(request)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(response.Body, 1<<20))
	if response.StatusCode < 200 || response.StatusCode > 299 {
		return fmt.Errorf("copy-link request failed: http %d: %s", response.StatusCode, strings.TrimSpace(string(body)))
	}
	var link struct {
		URL string `json:"url"`
	}
	if err := json.Unmarshal(body, &link); err != nil || link.URL == "" {
		return fmt.Errorf("copy-link response is invalid")
	}
	return writeClipboard(link.URL)
}
