package accountdb

import (
	"errors"
)

const SchemaVersion = 1

var ErrInviteAuthenticationRequired = errors.New("sign in to the invited account before accepting")

type Database struct {
	SchemaVersion int                   `json:"schemaVersion"`
	Users         map[string]User       `json:"users"`
	Teams         map[string]Team       `json:"teams"`
	Memberships   map[string]Membership `json:"memberships"`
	Workspaces    map[string]Workspace  `json:"workspaces"`
	FileSpaces    map[string]FileSpace  `json:"fileSpaces"`
	Invites       map[string]TeamInvite `json:"invites"`
	Devices       map[string]Device     `json:"devices"`
	LoginCodes    map[string]LoginCode  `json:"loginCodes"`
	Sessions      map[string]Session    `json:"sessions"`
}

type User struct {
	ID        string `json:"id"`
	Email     string `json:"email"`
	Name      string `json:"name,omitempty"`
	CreatedAt string `json:"createdAt"`
}

type Team struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	Plan       string `json:"plan"`
	QuotaBytes int64  `json:"quotaBytes"`
	CreatedAt  string `json:"createdAt"`
}

type Membership struct {
	ID        string `json:"id"`
	TeamID    string `json:"teamID"`
	UserID    string `json:"userID"`
	Role      string `json:"role"`
	CreatedAt string `json:"createdAt"`
}

type Workspace struct {
	ID           string        `json:"id"`
	TeamID       string        `json:"teamID"`
	Name         string        `json:"name"`
	Storage      StorageConfig `json:"storage"`
	ControlKey   string        `json:"controlKey"`
	PriorityKey  string        `json:"priorityKey"`
	ObjectPrefix string        `json:"objectPrefix"`
	CreatedAt    string        `json:"createdAt"`
}

type FileSpace struct {
	ID           string     `json:"id"`
	TeamID       string     `json:"teamID"`
	WorkspaceID  string     `json:"workspaceID"`
	Name         string     `json:"name"`
	ControlKey   string     `json:"controlKey"`
	PriorityKey  string     `json:"priorityKey"`
	ObjectPrefix string     `json:"objectPrefix"`
	CreatedBy    string     `json:"createdBy,omitempty"`
	CreatedAt    string     `json:"createdAt"`
	AppConfig    *AppConfig `json:"appConfig,omitempty"`
}

type StorageConfig struct {
	Mode        string `json:"mode"`
	Provider    string `json:"provider"`
	Bucket      string `json:"bucket"`
	Region      string `json:"region"`
	EndpointURL string `json:"endpointURL,omitempty"`
	Prefix      string `json:"prefix,omitempty"`
}

type TeamInvite struct {
	ID          string `json:"id"`
	Token       string `json:"token,omitempty"`
	TeamID      string `json:"teamID"`
	WorkspaceID string `json:"workspaceID"`
	Email       string `json:"email,omitempty"`
	Role        string `json:"role"`
	CreatedBy   string `json:"createdBy"`
	CreatedAt   string `json:"createdAt"`
	ExpiresAt   string `json:"expiresAt"`
	AcceptedBy  string `json:"acceptedBy,omitempty"`
	AcceptedAt  string `json:"acceptedAt,omitempty"`
	RevokedAt   string `json:"revokedAt,omitempty"`
}

type Device struct {
	ID          string `json:"id"`
	DeviceID    string `json:"deviceID"`
	UserID      string `json:"userID"`
	TeamID      string `json:"teamID"`
	WorkspaceID string `json:"workspaceID"`
	CreatedAt   string `json:"createdAt"`
	LastSeenAt  string `json:"lastSeenAt"`
}

type LoginCode struct {
	ID        string `json:"id"`
	Email     string `json:"email"`
	Code      string `json:"code"`
	CreatedAt string `json:"createdAt"`
	ExpiresAt string `json:"expiresAt"`
	UsedAt    string `json:"usedAt,omitempty"`
}

type Session struct {
	ID         string `json:"id"`
	Token      string `json:"-"`
	TokenHash  string `json:"tokenHash"`
	UserID     string `json:"userID"`
	DeviceID   string `json:"deviceID,omitempty"`
	CreatedAt  string `json:"createdAt"`
	ExpiresAt  string `json:"expiresAt"`
	LastSeenAt string `json:"lastSeenAt"`
}

type TeamMember struct {
	Membership Membership `json:"membership"`
	User       User       `json:"user"`
	Devices    []Device   `json:"devices"`
}

type TeamState struct {
	Team        Team         `json:"team"`
	Workspaces  []Workspace  `json:"workspaces"`
	FileSpaces  []FileSpace  `json:"fileSpaces"`
	Memberships []Membership `json:"memberships"`
	Members     []TeamMember `json:"members"`
	Devices     []Device     `json:"devices"`
}

type CreateUserRequest struct {
	Email string `json:"email"`
	Name  string `json:"name,omitempty"`
}

type CreateTeamRequest struct {
	OwnerUserID string        `json:"ownerUserID"`
	Name        string        `json:"name"`
	Plan        string        `json:"plan,omitempty"`
	QuotaBytes  int64         `json:"quotaBytes,omitempty"`
	Workspace   string        `json:"workspace,omitempty"`
	DeviceID    string        `json:"deviceID,omitempty"`
	Storage     StorageConfig `json:"storage"`
}

type CreateInviteRequest struct {
	TeamID      string `json:"teamID"`
	WorkspaceID string `json:"workspaceID,omitempty"`
	Email       string `json:"email,omitempty"`
	Role        string `json:"role,omitempty"`
	CreatedBy   string `json:"createdBy,omitempty"`
}

type UpdateWorkspaceStorageRequest struct {
	TeamID      string        `json:"teamID,omitempty"`
	WorkspaceID string        `json:"workspaceID,omitempty"`
	Storage     StorageConfig `json:"storage"`
}

type CreateFileSpaceRequest struct {
	TeamID      string `json:"teamID,omitempty"`
	WorkspaceID string `json:"workspaceID,omitempty"`
	Name        string `json:"name"`
	CreatedBy   string `json:"createdBy,omitempty"`
	DeviceID    string `json:"deviceID,omitempty"`
}

type AcceptInviteRequest struct {
	Token        string `json:"token"`
	Email        string `json:"email"`
	Name         string `json:"name,omitempty"`
	DeviceID     string `json:"deviceID,omitempty"`
	SessionToken string `json:"-"`
}

type LoginRequest struct {
	Email    string `json:"email"`
	DeviceID string `json:"deviceID,omitempty"`
}

type RequestLoginCodeRequest struct {
	Email string `json:"email"`
}

type RequestLoginCodeResponse struct {
	Email     string `json:"email"`
	ExpiresAt string `json:"expiresAt"`
	DevCode   string `json:"devCode,omitempty"`
}

type VerifyLoginCodeRequest struct {
	Email    string `json:"email"`
	Code     string `json:"code"`
	DeviceID string `json:"deviceID,omitempty"`
}

type RestoreSessionRequest struct {
	DeviceID string `json:"deviceID,omitempty"`
}

type AcceptInviteResponse struct {
	User             User       `json:"user"`
	Team             Team       `json:"team"`
	Membership       Membership `json:"membership"`
	Workspace        Workspace  `json:"workspace"`
	Device           *Device    `json:"device,omitempty"`
	AppConfig        AppConfig  `json:"appConfig"`
	SessionToken     string     `json:"sessionToken,omitempty"`
	SessionExpiresAt string     `json:"sessionExpiresAt,omitempty"`
}

type LoginResponse struct {
	User             User          `json:"user"`
	Teams            []TeamAccount `json:"teams"`
	AppConfigs       []AppConfig   `json:"appConfigs"`
	SessionToken     string        `json:"sessionToken,omitempty"`
	SessionExpiresAt string        `json:"sessionExpiresAt,omitempty"`
}

type TeamAccount struct {
	Team       Team       `json:"team"`
	Membership Membership `json:"membership"`
	Workspace  Workspace  `json:"workspace"`
	Device     *Device    `json:"device,omitempty"`
	AppConfig  AppConfig  `json:"appConfig"`
}

type CreateTeamResponse struct {
	Team             Team       `json:"team"`
	Workspace        Workspace  `json:"workspace"`
	Membership       Membership `json:"membership"`
	Device           *Device    `json:"device,omitempty"`
	AppConfig        AppConfig  `json:"appConfig"`
	SessionToken     string     `json:"sessionToken,omitempty"`
	SessionExpiresAt string     `json:"sessionExpiresAt,omitempty"`
}

type CreateFileSpaceResponse struct {
	FileSpace FileSpace `json:"fileSpace"`
	AppConfig AppConfig `json:"appConfig"`
}

type AppConfig struct {
	AccountEmail    string `json:"accountEmail"`
	StorageMode     string `json:"storageMode"`
	StorageProvider string `json:"storageProvider"`
	TenantID        string `json:"tenantID"`
	WorkspaceID     string `json:"workspaceID"`
	Workspace       string `json:"workspace"`
	FileSpaceID     string `json:"fileSpaceID,omitempty"`
	FileSpace       string `json:"fileSpace,omitempty"`
	PlanName        string `json:"planName"`
	QuotaBytes      int64  `json:"quotaBytes"`
	Bucket          string `json:"bucket"`
	Region          string `json:"region"`
	EndpointURL     string `json:"endpointURL,omitempty"`
	Prefix          string `json:"prefix,omitempty"`
	ObjectPrefix    string `json:"objectPrefix,omitempty"`
	ControlKey      string `json:"controlKey"`
	PriorityKey     string `json:"priorityKey"`
	DeviceID        string `json:"deviceID,omitempty"`
}
