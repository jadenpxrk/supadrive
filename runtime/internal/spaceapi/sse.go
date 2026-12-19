package spaceapi

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

type EventHandlers struct {
	OnRevision   func(int64)
	OnKeyRevoked func(KeyRevokedEvent)
}

func (c *Client) SubscribeEvents(ctx context.Context, afterRev int64, branch string, onRevision func(int64)) error {
	return c.SubscribeEventsWithHandlers(ctx, afterRev, branch, EventHandlers{OnRevision: onRevision})
}

func (c *Client) SubscribeEventsWithHandlers(ctx context.Context, afterRev int64, branch string, handlers EventHandlers) error {
	q := url.Values{}
	q.Set("after", strconv.FormatInt(afterRev, 10))
	if branch != "" {
		q.Set("branch", branch)
	}
	req, err := c.newRequest(ctx, http.MethodGet, "/v1/files/events", q, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "text/event-stream")
	req.Header.Set("Cache-Control", "no-cache")

	streamClient := *c.httpClient
	streamClient.Timeout = 0
	resp, err := streamClient.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return nil
		}
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		return parseAPIError(resp)
	}

	reader := bufio.NewReader(resp.Body)
	var eventName string
	var dataLines []string

	dispatch := func() {
		if len(dataLines) == 0 {
			eventName = ""
			return
		}
		data := strings.Join(dataLines, "\n")
		name := eventName
		eventName = ""
		dataLines = nil
		switch {
		case name == "revision" && handlers.OnRevision != nil:
			var ev RevisionEvent
			if err := json.Unmarshal([]byte(data), &ev); err == nil && ev.Revision > 0 {
				handlers.OnRevision(ev.Revision)
			}
		case name == "key_revoked" && handlers.OnKeyRevoked != nil:
			var ev KeyRevokedEvent
			if err := json.Unmarshal([]byte(data), &ev); err == nil {
				handlers.OnKeyRevoked(ev)
			}
		}
	}

	for {
		line, err := reader.ReadString('\n')
		if len(line) > 0 {
			line = strings.TrimRight(line, "\r\n")
			switch {
			case line == "":
				dispatch()
			case strings.HasPrefix(line, ":"):
			case strings.HasPrefix(line, "event:"):
				eventName = strings.TrimSpace(strings.TrimPrefix(line, "event:"))
			case strings.HasPrefix(line, "data:"):
				val := strings.TrimPrefix(line, "data:")
				val = strings.TrimPrefix(val, " ")
				dataLines = append(dataLines, val)
			}
		}
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			if errors.Is(err, io.EOF) {
				dispatch()
				return io.EOF
			}
			return err
		}
	}
}
