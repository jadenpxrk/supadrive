package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"supadrive/internal/accountdb"
)

const maximumJSONBodyBytes = 1024 * 1024

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintf(os.Stderr, "supadrive-account: %v\n", err)
		os.Exit(1)
	}
}

func run(args []string) error {
	if len(args) == 0 {
		return usage()
	}
	switch args[0] {
	case "serve":
		return runServe(args[1:])
	case "create-user":
		return runCreateUser(args[1:])
	case "create-team":
		return runCreateTeam(args[1:])
	case "login":
		return runLogin(args[1:])
	case "request-login-code":
		return runRequestLoginCode(args[1:])
	case "verify-login-code":
		return runVerifyLoginCode(args[1:])
	case "invite":
		return runInvite(args[1:])
	case "list-invites":
		return runListInvites(args[1:])
	case "revoke-invite":
		return runRevokeInvite(args[1:])
	case "accept-invite":
		return runAcceptInvite(args[1:])
	default:
		return usage()
	}
}

func usage() error {
	return errors.New("usage: supadrive-account serve|create-user|login|request-login-code|verify-login-code|create-team|invite|list-invites|revoke-invite|accept-invite [flags]")
}

func defaultDBPath() string {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return filepath.Join(os.TempDir(), "supadrive-account-db.json")
	}
	return filepath.Join(home, "Library", "Application Support", "Supadrive", "Account.local.json")
}

func defaultSQLiteDBPath() string {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return filepath.Join(os.TempDir(), "supadrive-account.sqlite")
	}
	return filepath.Join(home, "Library", "Application Support", "Supadrive", "Account.sqlite")
}

func defaultStoreKind() string {
	return firstNonEmpty(os.Getenv("SUPADRIVE_ACCOUNT_STORE"), "sqlite")
}

func defaultStorePath(kind string) string {
	switch strings.ToLower(strings.TrimSpace(kind)) {
	case "sqlite":
		return firstNonEmpty(os.Getenv("SUPADRIVE_ACCOUNT_DB"), defaultSQLiteDBPath())
	default:
		return firstNonEmpty(os.Getenv("SUPADRIVE_ACCOUNT_DB"), defaultDBPath())
	}
}

func openAccountStore(kind, path string) (*accountdb.Store, error) {
	switch strings.ToLower(strings.TrimSpace(kind)) {
	case "", "json", "file":
		return accountdb.New(path), nil
	case "sqlite":
		return accountdb.NewSQLite(path), nil
	default:
		return nil, fmt.Errorf("unsupported account store %q; use json or sqlite", kind)
	}
}

func selectedDBPath(flags *flag.FlagSet, kind, current string) string {
	explicit := false
	flags.Visit(func(f *flag.Flag) {
		if f.Name == "db" {
			explicit = true
		}
	})
	if explicit {
		return current
	}
	return defaultStorePath(kind)
}

func runServe(args []string) error {
	flags := flag.NewFlagSet("serve", flag.ContinueOnError)
	flags.SetOutput(os.Stderr)
	addr := flags.String("addr", "127.0.0.1:38283", "Supadrive account backend listen address")
	storeKind := flags.String("store", defaultStoreKind(), "account store backend: json or sqlite")
	dbPath := flags.String("db", defaultStorePath(defaultStoreKind()), "account database path")
	defaultBucket := flags.String("default-bucket", os.Getenv("SUPADRIVE_ACCOUNT_STORAGE_BUCKET"), "default Supadrive-managed storage bucket")
	defaultRegion := flags.String("default-region", firstNonEmpty(os.Getenv("SUPADRIVE_ACCOUNT_STORAGE_REGION"), os.Getenv("AWS_REGION"), os.Getenv("AWS_DEFAULT_REGION")), "default Supadrive-managed storage region")
	defaultEndpoint := flags.String("default-endpoint-url", os.Getenv("SUPADRIVE_ACCOUNT_STORAGE_ENDPOINT_URL"), "default S3-compatible endpoint URL")
	defaultPrefix := flags.String("default-prefix", os.Getenv("SUPADRIVE_ACCOUNT_STORAGE_PREFIX"), "default storage prefix")
	allowDirectLogin := flags.Bool("allow-direct-login", envBool("SUPADRIVE_ACCOUNT_ALLOW_DIRECT_LOGIN"), "enable dev-only email-only login")
	returnLoginCodes := flags.Bool("return-login-codes", envBool("SUPADRIVE_ACCOUNT_RETURN_LOGIN_CODES"), "enable dev-only sign-in code echo in API responses")
	loginCodeWebhook := flags.String("login-code-webhook-url", os.Getenv("SUPADRIVE_ACCOUNT_LOGIN_CODE_WEBHOOK_URL"), "webhook URL for sign-in code delivery")
	inviteWebhook := flags.String("invite-webhook-url", os.Getenv("SUPADRIVE_ACCOUNT_INVITE_WEBHOOK_URL"), "webhook URL for team invite delivery")
	if err := flags.Parse(args); err != nil {
		return err
	}
	store, err := openAccountStore(*storeKind, selectedDBPath(flags, *storeKind, *dbPath))
	if err != nil {
		return err
	}
	var delivery loginCodeDelivery
	if strings.TrimSpace(*loginCodeWebhook) != "" {
		delivery = webhookLoginCodeDelivery{
			url:    strings.TrimSpace(*loginCodeWebhook),
			client: &http.Client{Timeout: 10 * time.Second},
		}
	}
	var inviteDelivery teamInviteDelivery
	if strings.TrimSpace(*inviteWebhook) != "" {
		inviteDelivery = webhookTeamInviteDelivery{
			url:    strings.TrimSpace(*inviteWebhook),
			client: &http.Client{Timeout: 10 * time.Second},
		}
	}
	server := newServerWithConfig(store, serverConfig{
		defaultStorage: accountdb.StorageConfig{
			Mode:        "supadrive-hosted",
			Provider:    "s3",
			Bucket:      *defaultBucket,
			Region:      *defaultRegion,
			EndpointURL: *defaultEndpoint,
			Prefix:      *defaultPrefix,
		},
		allowDirectLogin: *allowDirectLogin,
		returnLoginCodes: *returnLoginCodes,
		codeDelivery:     delivery,
		inviteDelivery:   inviteDelivery,
	})
	log.Printf("supadrive account backend listening addr=%s store=%s db=%s", *addr, *storeKind, selectedDBPath(flags, *storeKind, *dbPath))
	httpServer := &http.Server{
		Addr:              *addr,
		Handler:           server,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       60 * time.Second,
	}
	return httpServer.ListenAndServe()
}

func runCreateUser(args []string) error {
	flags := flag.NewFlagSet("create-user", flag.ContinueOnError)
	flags.SetOutput(os.Stderr)
	storeKind := flags.String("store", defaultStoreKind(), "account store backend: json or sqlite")
	dbPath := flags.String("db", defaultStorePath(defaultStoreKind()), "account database path")
	email := flags.String("email", "", "user email")
	name := flags.String("name", "", "user display name")
	if err := flags.Parse(args); err != nil {
		return err
	}
	store, err := openAccountStore(*storeKind, selectedDBPath(flags, *storeKind, *dbPath))
	if err != nil {
		return err
	}
	user, err := store.CreateUser(accountdb.CreateUserRequest{Email: *email, Name: *name})
	if err != nil {
		return err
	}
	return printJSON(user)
}

func runCreateTeam(args []string) error {
	flags := flag.NewFlagSet("create-team", flag.ContinueOnError)
	flags.SetOutput(os.Stderr)
	storeKind := flags.String("store", defaultStoreKind(), "account store backend: json or sqlite")
	dbPath := flags.String("db", defaultStorePath(defaultStoreKind()), "account database path")
	owner := flags.String("owner-user-id", "", "owner user ID")
	name := flags.String("name", "Supadrive Team", "team name")
	plan := flags.String("plan", "Supadrive Starter", "plan name")
	quota := flags.Int64("quota-bytes", 100*1_000_000_000, "team quota bytes")
	workspace := flags.String("workspace", "", "workspace name")
	deviceID := flags.String("device-id", "", "Supadrive device ID")
	bucket := flags.String("bucket", os.Getenv("SUPADRIVE_ACCOUNT_STORAGE_BUCKET"), "storage bucket")
	region := flags.String("region", firstNonEmpty(os.Getenv("SUPADRIVE_ACCOUNT_STORAGE_REGION"), os.Getenv("AWS_REGION"), os.Getenv("AWS_DEFAULT_REGION")), "storage region")
	endpoint := flags.String("endpoint-url", os.Getenv("SUPADRIVE_ACCOUNT_STORAGE_ENDPOINT_URL"), "optional S3-compatible endpoint")
	prefix := flags.String("prefix", os.Getenv("SUPADRIVE_ACCOUNT_STORAGE_PREFIX"), "storage prefix")
	if err := flags.Parse(args); err != nil {
		return err
	}
	store, err := openAccountStore(*storeKind, selectedDBPath(flags, *storeKind, *dbPath))
	if err != nil {
		return err
	}
	ownerUser, err := store.User(*owner)
	if err != nil {
		return err
	}
	response, err := store.CreateTeamWithAppConfig(accountdb.CreateTeamRequest{
		OwnerUserID: *owner,
		Name:        *name,
		Plan:        *plan,
		QuotaBytes:  *quota,
		Workspace:   *workspace,
		DeviceID:    *deviceID,
		Storage: accountdb.StorageConfig{
			Mode:        "supadrive-hosted",
			Provider:    "s3",
			Bucket:      *bucket,
			Region:      *region,
			EndpointURL: *endpoint,
			Prefix:      *prefix,
		},
	}, ownerUser.Email, *deviceID)
	if err != nil {
		return err
	}
	return printJSON(response)
}

func runLogin(args []string) error {
	flags := flag.NewFlagSet("login", flag.ContinueOnError)
	flags.SetOutput(os.Stderr)
	storeKind := flags.String("store", defaultStoreKind(), "account store backend: json or sqlite")
	dbPath := flags.String("db", defaultStorePath(defaultStoreKind()), "account database path")
	email := flags.String("email", "", "user email")
	deviceID := flags.String("device-id", "", "Supadrive device ID")
	if err := flags.Parse(args); err != nil {
		return err
	}
	store, err := openAccountStore(*storeKind, selectedDBPath(flags, *storeKind, *dbPath))
	if err != nil {
		return err
	}
	response, err := store.Login(accountdb.LoginRequest{Email: *email, DeviceID: *deviceID})
	if err != nil {
		return err
	}
	return printJSON(response)
}

func runRequestLoginCode(args []string) error {
	flags := flag.NewFlagSet("request-login-code", flag.ContinueOnError)
	flags.SetOutput(os.Stderr)
	storeKind := flags.String("store", defaultStoreKind(), "account store backend: json or sqlite")
	dbPath := flags.String("db", defaultStorePath(defaultStoreKind()), "account database path")
	email := flags.String("email", "", "user email")
	if err := flags.Parse(args); err != nil {
		return err
	}
	store, err := openAccountStore(*storeKind, selectedDBPath(flags, *storeKind, *dbPath))
	if err != nil {
		return err
	}
	response, err := store.RequestLoginCode(accountdb.RequestLoginCodeRequest{Email: *email})
	if err != nil {
		return err
	}
	return printJSON(response)
}

func runVerifyLoginCode(args []string) error {
	flags := flag.NewFlagSet("verify-login-code", flag.ContinueOnError)
	flags.SetOutput(os.Stderr)
	storeKind := flags.String("store", defaultStoreKind(), "account store backend: json or sqlite")
	dbPath := flags.String("db", defaultStorePath(defaultStoreKind()), "account database path")
	email := flags.String("email", "", "user email")
	code := flags.String("code", "", "sign-in code")
	deviceID := flags.String("device-id", "", "Supadrive device ID")
	if err := flags.Parse(args); err != nil {
		return err
	}
	store, err := openAccountStore(*storeKind, selectedDBPath(flags, *storeKind, *dbPath))
	if err != nil {
		return err
	}
	response, err := store.VerifyLoginCode(accountdb.VerifyLoginCodeRequest{
		Email:    *email,
		Code:     *code,
		DeviceID: *deviceID,
	})
	if err != nil {
		return err
	}
	return printJSON(response)
}

func runInvite(args []string) error {
	flags := flag.NewFlagSet("invite", flag.ContinueOnError)
	flags.SetOutput(os.Stderr)
	storeKind := flags.String("store", defaultStoreKind(), "account store backend: json or sqlite")
	dbPath := flags.String("db", defaultStorePath(defaultStoreKind()), "account database path")
	teamID := flags.String("team-id", "", "team ID")
	workspaceID := flags.String("workspace-id", "", "workspace ID")
	email := flags.String("email", "", "invited email address (required)")
	role := flags.String("role", "member", "team role")
	createdBy := flags.String("created-by", "", "creator owner user ID")
	if err := flags.Parse(args); err != nil {
		return err
	}
	store, err := openAccountStore(*storeKind, selectedDBPath(flags, *storeKind, *dbPath))
	if err != nil {
		return err
	}
	invite, err := store.CreateInvite(accountdb.CreateInviteRequest{
		TeamID:      *teamID,
		WorkspaceID: *workspaceID,
		Email:       *email,
		Role:        *role,
		CreatedBy:   *createdBy,
	})
	if err != nil {
		return err
	}
	return printJSON(invite)
}

func runListInvites(args []string) error {
	flags := flag.NewFlagSet("list-invites", flag.ContinueOnError)
	flags.SetOutput(os.Stderr)
	storeKind := flags.String("store", defaultStoreKind(), "account store backend: json or sqlite")
	dbPath := flags.String("db", defaultStorePath(defaultStoreKind()), "account database path")
	teamID := flags.String("team-id", "", "team ID")
	if err := flags.Parse(args); err != nil {
		return err
	}
	store, err := openAccountStore(*storeKind, selectedDBPath(flags, *storeKind, *dbPath))
	if err != nil {
		return err
	}
	invites, err := store.ListInvites(*teamID)
	if err != nil {
		return err
	}
	return printJSON(map[string]any{"invites": invites})
}

func runRevokeInvite(args []string) error {
	flags := flag.NewFlagSet("revoke-invite", flag.ContinueOnError)
	flags.SetOutput(os.Stderr)
	storeKind := flags.String("store", defaultStoreKind(), "account store backend: json or sqlite")
	dbPath := flags.String("db", defaultStorePath(defaultStoreKind()), "account database path")
	token := flags.String("token", "", "team invite ID or token")
	if err := flags.Parse(args); err != nil {
		return err
	}
	store, err := openAccountStore(*storeKind, selectedDBPath(flags, *storeKind, *dbPath))
	if err != nil {
		return err
	}
	invite, err := store.RevokeInvite(*token)
	if err != nil {
		return err
	}
	return printJSON(invite)
}

func runAcceptInvite(args []string) error {
	flags := flag.NewFlagSet("accept-invite", flag.ContinueOnError)
	flags.SetOutput(os.Stderr)
	storeKind := flags.String("store", defaultStoreKind(), "account store backend: json or sqlite")
	dbPath := flags.String("db", defaultStorePath(defaultStoreKind()), "account database path")
	token := flags.String("token", "", "team invite token")
	email := flags.String("email", "", "user email")
	name := flags.String("name", "", "user display name")
	deviceID := flags.String("device-id", "", "Supadrive device ID")
	if err := flags.Parse(args); err != nil {
		return err
	}
	store, err := openAccountStore(*storeKind, selectedDBPath(flags, *storeKind, *dbPath))
	if err != nil {
		return err
	}
	response, err := store.AcceptInvite(accountdb.AcceptInviteRequest{
		Token:        *token,
		Email:        *email,
		Name:         *name,
		DeviceID:     *deviceID,
		SessionToken: os.Getenv("SUPADRIVE_SESSION_TOKEN"),
	})
	if err != nil {
		return err
	}
	return printJSON(response)
}

type server struct {
	store  *accountdb.Store
	mux    *http.ServeMux
	config serverConfig
}

type serverConfig struct {
	defaultStorage   accountdb.StorageConfig
	allowDirectLogin bool
	returnLoginCodes bool
	codeDelivery     loginCodeDelivery
	inviteDelivery   teamInviteDelivery
}

type loginCodeDelivery interface {
	DeliverLoginCode(email, code, expiresAt string) error
}

type webhookLoginCodeDelivery struct {
	url    string
	client *http.Client
}

func (d webhookLoginCodeDelivery) DeliverLoginCode(email, code, expiresAt string) error {
	if strings.TrimSpace(d.url) == "" {
		return errors.New("login code webhook url is required")
	}
	client := d.client
	if client == nil {
		client = &http.Client{Timeout: 10 * time.Second}
	}
	body, err := json.Marshal(map[string]string{
		"email":     email,
		"code":      code,
		"expiresAt": expiresAt,
	})
	if err != nil {
		return err
	}
	req, err := http.NewRequest(http.MethodPost, d.url, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("login code webhook returned status %d", resp.StatusCode)
	}
	return nil
}

type teamInviteDelivery interface {
	DeliverTeamInvite(invite accountdb.TeamInvite, team accountdb.Team, workspace accountdb.Workspace) error
}

type webhookTeamInviteDelivery struct {
	url    string
	client *http.Client
}

func (d webhookTeamInviteDelivery) DeliverTeamInvite(invite accountdb.TeamInvite, team accountdb.Team, workspace accountdb.Workspace) error {
	if strings.TrimSpace(d.url) == "" {
		return errors.New("team invite webhook url is required")
	}
	client := d.client
	if client == nil {
		client = &http.Client{Timeout: 10 * time.Second}
	}
	body, err := json.Marshal(map[string]any{
		"email":         invite.Email,
		"token":         invite.Token,
		"role":          invite.Role,
		"teamID":        team.ID,
		"teamName":      team.Name,
		"workspaceID":   workspace.ID,
		"workspaceName": workspace.Name,
		"createdBy":     invite.CreatedBy,
		"createdAt":     invite.CreatedAt,
	})
	if err != nil {
		return err
	}
	req, err := http.NewRequest(http.MethodPost, d.url, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("team invite webhook returned status %d", resp.StatusCode)
	}
	return nil
}

func newServer(store *accountdb.Store) http.Handler {
	return newServerWithConfig(store, serverConfig{})
}

func newServerWithConfig(store *accountdb.Store, config serverConfig) http.Handler {
	s := &server{store: store, mux: http.NewServeMux(), config: config}
	s.mux.HandleFunc("/v1/users", s.handleUsers)
	s.mux.HandleFunc("/v1/login", s.handleLogin)
	s.mux.HandleFunc("/v1/login/code", s.handleLoginCode)
	s.mux.HandleFunc("/v1/login/verify", s.handleLoginVerify)
	s.mux.HandleFunc("/v1/session/restore", s.handleSessionRestore)
	s.mux.HandleFunc("/v1/teams", s.handleTeams)
	s.mux.HandleFunc("/v1/teams/", s.handleTeamPath)
	s.mux.HandleFunc("/v1/invites/", s.handleInvitePath)
	s.mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})
	return s
}

func (s *server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	s.mux.ServeHTTP(w, r)
}

func (s *server) handleUsers(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	var req accountdb.CreateUserRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	user, err := s.store.CreateUser(req)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, user)
}

func (s *server) handleLogin(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	if !s.config.allowDirectLogin {
		writeError(w, http.StatusForbidden, "direct login is disabled")
		return
	}
	var req accountdb.LoginRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	response, err := s.store.Login(req)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, response)
}

func (s *server) handleLoginCode(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	if !s.config.returnLoginCodes && s.config.codeDelivery == nil {
		writeError(w, http.StatusServiceUnavailable, "sign-in code delivery is not configured")
		return
	}
	var req accountdb.RequestLoginCodeRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	response, err := s.store.RequestLoginCode(req)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if s.config.codeDelivery != nil {
		if err := s.config.codeDelivery.DeliverLoginCode(response.Email, response.DevCode, response.ExpiresAt); err != nil {
			writeError(w, http.StatusBadGateway, "sign-in code delivery failed")
			return
		}
	}
	if !s.config.returnLoginCodes {
		response.DevCode = ""
	}
	writeJSON(w, http.StatusOK, response)
}

func (s *server) handleLoginVerify(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	var req accountdb.VerifyLoginCodeRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	response, err := s.store.VerifyLoginCode(req)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, response)
}

func (s *server) handleSessionRestore(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	session, user, ok := s.requireSession(w, r)
	if !ok {
		return
	}
	var req accountdb.RestoreSessionRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	deviceID := strings.TrimSpace(req.DeviceID)
	if deviceID == "" {
		deviceID = session.DeviceID
	}
	response, err := s.store.Login(accountdb.LoginRequest{
		Email:    user.Email,
		DeviceID: deviceID,
	})
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	response.SessionExpiresAt = session.ExpiresAt
	writeJSON(w, http.StatusOK, response)
}

func (s *server) handleTeams(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	var req accountdb.CreateTeamRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	owner, err := s.store.User(req.OwnerUserID)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	req.Storage = storageWithDefault(req.Storage, s.config.defaultStorage)
	response, err := s.store.CreateTeamWithAppConfig(req, owner.Email, req.DeviceID)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, response)
}

func (s *server) handleTeamPath(w http.ResponseWriter, r *http.Request) {
	trimmed := strings.TrimPrefix(r.URL.Path, "/v1/teams/")
	parts := strings.Split(strings.Trim(trimmed, "/"), "/")
	if len(parts) == 1 && r.Method == http.MethodGet {
		session, user, ok := s.requireTeamSession(w, r, parts[0])
		if !ok {
			return
		}
		state, err := s.store.TeamStateForAccount(parts[0], user.Email, session.DeviceID)
		if err != nil {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, state)
		return
	}
	if len(parts) == 2 && parts[1] == "invites" && r.Method == http.MethodPost {
		_, user, ok := s.requireTeamSession(w, r, parts[0])
		if !ok {
			return
		}
		allowed, err := s.store.UserCanManageTeam(user.ID, parts[0])
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		if !allowed {
			writeError(w, http.StatusForbidden, "forbidden")
			return
		}
		var req accountdb.CreateInviteRequest
		if !decodeJSON(w, r, &req) {
			return
		}
		req.TeamID = parts[0]
		req.CreatedBy = user.ID
		invite, err := s.store.CreateInvite(req)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		if s.config.inviteDelivery != nil && strings.TrimSpace(invite.Email) != "" {
			state, err := s.store.TeamState(parts[0])
			if err != nil {
				writeError(w, http.StatusBadRequest, err.Error())
				return
			}
			workspace, ok := workspaceByID(state.Workspaces, invite.WorkspaceID)
			if !ok {
				writeError(w, http.StatusBadRequest, "workspace does not exist")
				return
			}
			if err := s.config.inviteDelivery.DeliverTeamInvite(invite, state.Team, workspace); err != nil {
				writeError(w, http.StatusBadGateway, "team invite delivery failed")
				return
			}
		}
		writeJSON(w, http.StatusOK, invite)
		return
	}
	if len(parts) == 2 && parts[1] == "invites" && r.Method == http.MethodGet {
		_, user, ok := s.requireTeamSession(w, r, parts[0])
		if !ok {
			return
		}
		allowed, err := s.store.UserCanManageTeam(user.ID, parts[0])
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		if !allowed {
			writeError(w, http.StatusForbidden, "forbidden")
			return
		}
		invites, err := s.store.ListInvites(parts[0])
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"invites": invites})
		return
	}
	if len(parts) == 4 && parts[1] == "workspaces" && parts[3] == "storage" && r.Method == http.MethodPatch {
		if _, _, ok := s.requireTeamSession(w, r, parts[0]); !ok {
			return
		}
		var req accountdb.UpdateWorkspaceStorageRequest
		if !decodeJSON(w, r, &req) {
			return
		}
		req.TeamID = parts[0]
		req.WorkspaceID = parts[2]
		req.Storage = storageWithDefault(req.Storage, s.config.defaultStorage)
		workspace, err := s.store.UpdateWorkspaceStorage(req)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, workspace)
		return
	}
	if len(parts) == 4 && parts[1] == "workspaces" && parts[3] == "file-spaces" && r.Method == http.MethodPost {
		session, user, ok := s.requireTeamSession(w, r, parts[0])
		if !ok {
			return
		}
		var req accountdb.CreateFileSpaceRequest
		if !decodeJSON(w, r, &req) {
			return
		}
		req.TeamID = parts[0]
		req.WorkspaceID = parts[2]
		if strings.TrimSpace(req.CreatedBy) == "" {
			req.CreatedBy = user.ID
		}
		if strings.TrimSpace(req.DeviceID) == "" {
			req.DeviceID = session.DeviceID
		}
		response, err := s.store.CreateFileSpace(req, user.Email, req.DeviceID)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, response)
		return
	}
	writeError(w, http.StatusNotFound, "not found")
}

func workspaceByID(workspaces []accountdb.Workspace, workspaceID string) (accountdb.Workspace, bool) {
	for _, workspace := range workspaces {
		if workspace.ID == workspaceID {
			return workspace, true
		}
	}
	return accountdb.Workspace{}, false
}

func (s *server) handleInvitePath(w http.ResponseWriter, r *http.Request) {
	trimmed := strings.TrimPrefix(r.URL.Path, "/v1/invites/")
	parts := strings.Split(strings.Trim(trimmed, "/"), "/")
	if len(parts) == 1 && r.Method == http.MethodDelete {
		_, user, ok := s.requireSession(w, r)
		if !ok {
			return
		}
		allowed, err := s.store.UserCanManageInvite(user.ID, parts[0])
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		if !allowed {
			writeError(w, http.StatusForbidden, "forbidden")
			return
		}
		invite, err := s.store.RevokeInvite(parts[0])
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, invite)
		return
	}
	if len(parts) != 2 || parts[1] != "accept" || r.Method != http.MethodPost {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	var req accountdb.AcceptInviteRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	req.Token = parts[0]
	req.SessionToken = bearerToken(r.Header.Get("Authorization"))
	response, err := s.store.AcceptInvite(req)
	if err != nil {
		if errors.Is(err, accountdb.ErrInviteAuthenticationRequired) {
			writeError(w, http.StatusUnauthorized, err.Error())
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, response)
}

func (s *server) requireTeamSession(w http.ResponseWriter, r *http.Request, teamID string) (accountdb.Session, accountdb.User, bool) {
	session, user, ok := s.requireSession(w, r)
	if !ok {
		return accountdb.Session{}, accountdb.User{}, false
	}
	allowed, err := s.store.UserCanAccessTeam(user.ID, teamID)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return accountdb.Session{}, accountdb.User{}, false
	}
	if !allowed {
		writeError(w, http.StatusForbidden, "forbidden")
		return accountdb.Session{}, accountdb.User{}, false
	}
	return session, user, true
}

func (s *server) requireSession(w http.ResponseWriter, r *http.Request) (accountdb.Session, accountdb.User, bool) {
	token := bearerToken(r.Header.Get("Authorization"))
	session, user, err := s.store.AuthenticateSession(token)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "authentication required")
		return accountdb.Session{}, accountdb.User{}, false
	}
	return session, user, true
}

func bearerToken(value string) string {
	fields := strings.Fields(value)
	if len(fields) != 2 || !strings.EqualFold(fields[0], "Bearer") {
		return ""
	}
	return fields[1]
}

func decodeJSON(w http.ResponseWriter, r *http.Request, dst any) bool {
	defer r.Body.Close()
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, maximumJSONBodyBytes))
	if err := decoder.Decode(dst); err != nil {
		var maximumBytesError *http.MaxBytesError
		if errors.As(err, &maximumBytesError) {
			writeError(w, http.StatusRequestEntityTooLarge, "request body too large")
			return false
		}
		writeError(w, http.StatusBadRequest, "invalid json")
		return false
	}
	if err := decoder.Decode(&struct{}{}); err != io.EOF {
		writeError(w, http.StatusBadRequest, "invalid json")
		return false
	}
	return true
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"error": message})
}

func printJSON(value any) error {
	encoder := json.NewEncoder(os.Stdout)
	encoder.SetIndent("", "  ")
	return encoder.Encode(value)
}

func storageWithDefault(storage, fallback accountdb.StorageConfig) accountdb.StorageConfig {
	if strings.TrimSpace(storage.Mode) == "" {
		storage.Mode = firstNonEmpty(fallback.Mode, "supadrive-hosted")
	}
	if strings.TrimSpace(storage.Provider) == "" {
		storage.Provider = firstNonEmpty(fallback.Provider, "s3")
	}
	if strings.TrimSpace(storage.Bucket) == "" {
		storage.Bucket = fallback.Bucket
	}
	if strings.TrimSpace(storage.Region) == "" {
		storage.Region = fallback.Region
	}
	if strings.TrimSpace(storage.EndpointURL) == "" {
		storage.EndpointURL = fallback.EndpointURL
	}
	if strings.TrimSpace(storage.Prefix) == "" {
		storage.Prefix = fallback.Prefix
	}
	return storage
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return value
		}
	}
	return ""
}

func envBool(name string) bool {
	value := strings.ToLower(strings.TrimSpace(os.Getenv(name)))
	return value == "1" || value == "true" || value == "yes" || value == "on"
}
