package spaceapi

import (
	"fmt"
	"strings"
)

type AccessKeyStorage struct {
	Bucket       string `json:"bucket"`
	Region       string `json:"region"`
	EndpointURL  string `json:"endpointURL,omitempty"`
	ObjectPrefix string `json:"objectPrefix"`
}

type AccessKeyMe struct {
	ID            string           `json:"id"`
	Name          string           `json:"name"`
	TeamID        string           `json:"teamID"`
	WorkspaceID   string           `json:"workspaceID"`
	FileSpaceID   string           `json:"fileSpaceID"`
	BranchID      *string          `json:"branchID"`
	Access        string           `json:"access"`
	ExpiresAt     *string          `json:"expiresAt"`
	CaseSensitive bool             `json:"caseSensitive"`
	Storage       AccessKeyStorage `json:"storage"`
}

type AccessKeySummary struct {
	ID          string  `json:"id"`
	TeamID      string  `json:"teamID"`
	WorkspaceID string  `json:"workspaceID"`
	FileSpaceID string  `json:"fileSpaceID"`
	BranchID    *string `json:"branchID"`
	Name        string  `json:"name"`
	KeyPrefix   string  `json:"keyPrefix"`
	Access      string  `json:"access"`
	CreatedBy   string  `json:"createdBy"`
	CreatedAt   string  `json:"createdAt"`
	ExpiresAt   *string `json:"expiresAt"`
	RevokedAt   *string `json:"revokedAt"`
	LastUsedAt  *string `json:"lastUsedAt"`
}

type CreatedAccessKey struct {
	AccessKeySummary
	Secret string `json:"secret"`
}

type CreateKeyRequest struct {
	Name             string `json:"name"`
	Access           string `json:"access"`
	BranchID         string `json:"branchID,omitempty"`
	ExpiresInSeconds *int   `json:"expiresInSeconds,omitempty"`
}

type ListKeysResponse struct {
	Keys []AccessKeySummary `json:"keys"`
}

type RevokeKeyResponse struct {
	Revoked bool   `json:"revoked"`
	ID      string `json:"id"`
}

type FileSpaceItem struct {
	ID              string           `json:"id"`
	FileSpaceID     string           `json:"fileSpaceID"`
	BranchID        string           `json:"branchID,omitempty"`
	ParentItemID    *string          `json:"parentItemID"`
	Kind            string           `json:"kind"`
	Name            string           `json:"name"`
	Mode            *uint32          `json:"mode,omitempty"`
	LinkTarget      string           `json:"linkTarget,omitempty"`
	Version         int              `json:"version"`
	SizeBytes       *uint64          `json:"sizeBytes,omitempty"`
	ContentType     string           `json:"contentType,omitempty"`
	ModifiedAt      string           `json:"modifiedAt"`
	ObjectKey       string           `json:"objectKey,omitempty"`
	ObjectETag      string           `json:"objectETag,omitempty"`
	ObjectVersionID string           `json:"objectVersionID,omitempty"`
	ContentSha256   string           `json:"contentSha256,omitempty"`
	OriginItemID    *string          `json:"originItemID,omitempty"`
	ChunkSizeBytes  *uint64          `json:"chunkSizeBytes,omitempty"`
	Bucket          string           `json:"bucket,omitempty"`
	Region          string           `json:"region,omitempty"`
	Endpoint        string           `json:"endpoint,omitempty"`
	UploadStatus    string           `json:"uploadStatus,omitempty"`
	SlabOffset      *int64           `json:"slabOffset,omitempty"`
	SlabLength      *int64           `json:"slabLength,omitempty"`
	Encrypted       bool             `json:"encrypted,omitempty"`
	EncryptionIV    string           `json:"encryptionIV,omitempty"`
	DekVersion      *int             `json:"dekVersion,omitempty"`
	Chunks          []map[string]any `json:"chunks,omitempty"`
	DeletedAt       string           `json:"deletedAt,omitempty"`
	InodeID         string           `json:"inodeID,omitempty"`
	Nlink           int              `json:"nlink,omitempty"`
}

type TreeResponse struct {
	Revision   int64           `json:"revision"`
	BranchID   string          `json:"branchID"`
	Path       string          `json:"path"`
	Items      []FileSpaceItem `json:"items"`
	NextCursor *string         `json:"nextCursor"`
}

type StatResponse struct {
	Revision int64         `json:"revision"`
	BranchID string        `json:"branchID"`
	Path     string        `json:"path"`
	Item     FileSpaceItem `json:"item"`
}

type ContentURLResponse struct {
	URL        string        `json:"url"`
	ExpiresAt  string        `json:"expiresAt"`
	Item       FileSpaceItem `json:"item"`
	SlabOffset *int64        `json:"slabOffset,omitempty"`
	SlabLength *int64        `json:"slabLength,omitempty"`
	RawBytes   []byte        `json:"-"`
}

type CommitResult struct {
	Status       string        `json:"status"`
	Revision     int64         `json:"revision"`
	Item         FileSpaceItem `json:"item"`
	DeletedCount int           `json:"deletedCount,omitempty"`
	ItemID       string        `json:"itemID,omitempty"`
}

type PrepareUploadRequest struct {
	Path               string  `json:"path"`
	SizeBytes          int64   `json:"sizeBytes"`
	ContentType        string  `json:"contentType,omitempty"`
	Mkdirs             bool    `json:"mkdirs,omitempty"`
	Mode               *uint32 `json:"mode,omitempty"`
	Branch             string  `json:"branch,omitempty"`
	Encrypted          bool    `json:"encrypted,omitempty"`
	EncryptedSizeBytes *int64  `json:"encryptedSizeBytes,omitempty"`
	ContentSha256      string  `json:"contentSha256,omitempty"`
	DekVersion         *int    `json:"dekVersion,omitempty"`
}

type PrepareSlabRequest struct {
	SizeBytes   int64  `json:"sizeBytes"`
	ContentType string `json:"contentType,omitempty"`
	Branch      string `json:"branch,omitempty"`
}

type SlabGrant struct {
	SlabID    string            `json:"slabID"`
	ObjectKey string            `json:"objectKey"`
	Method    string            `json:"method"`
	URL       string            `json:"url"`
	Headers   map[string]string `json:"headers"`
	ExpiresAt string            `json:"expiresAt"`
}

type EncryptionKeyInfo struct {
	EncryptionMode string `json:"encryptionMode"`
	DekVersion     int    `json:"dekVersion"`
	DekBase64      string `json:"dekBase64,omitempty"`
}

type RevisionEvent struct {
	FileSpaceID string `json:"fileSpaceID"`
	Revision    int64  `json:"revision"`
	EmittedAt   string `json:"emittedAt"`
}

type KeyRevokedEvent struct {
	Type        string   `json:"type"`
	FileSpaceID string   `json:"fileSpaceID"`
	KeyIDs      []string `json:"keyIDs"`
	EmittedAt   string   `json:"emittedAt"`
}

type UploadGrant struct {
	UploadID  string            `json:"uploadID"`
	Method    string            `json:"method"`
	URL       string            `json:"url"`
	Headers   map[string]string `json:"headers"`
	ObjectKey string            `json:"objectKey"`
	ExpiresAt string            `json:"expiresAt"`
	Item      FileSpaceItem     `json:"item"`
}

type FinalizeUploadRequest struct {
	BaseRevision *int64 `json:"baseRevision,omitempty"`
	Branch       string `json:"branch,omitempty"`
	DekVersion   *int   `json:"dekVersion,omitempty"`
}

type MkdirRequest struct {
	Path    string  `json:"path"`
	Parents bool    `json:"parents,omitempty"`
	Mode    *uint32 `json:"mode,omitempty"`
	Branch  string  `json:"branch,omitempty"`
}

type SymlinkRequest struct {
	Path    string  `json:"path"`
	Target  string  `json:"target"`
	Parents bool    `json:"parents,omitempty"`
	Mode    *uint32 `json:"mode,omitempty"`
	Branch  string  `json:"branch,omitempty"`
}

type RenameRequest struct {
	FromPath string `json:"fromPath"`
	ToPath   string `json:"toPath"`
	Replace  bool   `json:"replace,omitempty"`
	Branch   string `json:"branch,omitempty"`
}

type DeleteResponse struct {
	Status       string `json:"status"`
	Revision     int64  `json:"revision"`
	DeletedCount int    `json:"deletedCount"`
	ItemID       string `json:"itemID,omitempty"`
}

type BatchOperation struct {
	Op            string  `json:"op"`
	Path          string  `json:"path,omitempty"`
	FromPath      string  `json:"fromPath,omitempty"`
	ToPath        string  `json:"toPath,omitempty"`
	Target        string  `json:"target,omitempty"`
	Parents       bool    `json:"parents,omitempty"`
	Mkdirs        bool    `json:"mkdirs,omitempty"`
	Replace       bool    `json:"replace,omitempty"`
	Recursive     bool    `json:"recursive,omitempty"`
	Mode          *uint32 `json:"mode,omitempty"`
	ContentBase64 *string `json:"contentBase64,omitempty"`
	ContentType   string  `json:"contentType,omitempty"`
	SlabObjectKey string  `json:"slabObjectKey,omitempty"`
	Offset        *int64  `json:"offset,omitempty"`
	Length        *int64  `json:"length,omitempty"`
	SizeBytes     *int64  `json:"sizeBytes,omitempty"`
	ContentSha256 string  `json:"contentSha256,omitempty"`
	Encrypted     bool    `json:"encrypted,omitempty"`
	EncryptionIV  string  `json:"encryptionIV,omitempty"`
	DekVersion    *int    `json:"dekVersion,omitempty"`
}

type BatchRequest struct {
	Branch     string           `json:"branch,omitempty"`
	Operations []BatchOperation `json:"operations"`
}

type BatchOpResult struct {
	Op           string         `json:"op"`
	Status       string         `json:"status"`
	Revision     int64          `json:"revision"`
	Item         *FileSpaceItem `json:"item,omitempty"`
	ItemID       string         `json:"itemID,omitempty"`
	DeletedCount int            `json:"deletedCount,omitempty"`
}

type BatchResponse struct {
	Revision int64           `json:"revision"`
	Results  []BatchOpResult `json:"results"`
}

type BranchSummary struct {
	ID             string  `json:"id"`
	ParentBranchID *string `json:"parentBranchID"`
	BaseRevision   int64   `json:"baseRevision"`
	HeadRevision   int64   `json:"headRevision"`
	CreatedBy      *string `json:"createdBy"`
	CreatedAt      string  `json:"createdAt"`
}

type ListBranchesResponse struct {
	Branches []BranchSummary `json:"branches"`
}

type CreateBranchRequest struct {
	Name       string `json:"name"`
	FromBranch string `json:"fromBranch,omitempty"`
}

type LandBranchRequest struct {
	TargetBranch string `json:"targetBranch,omitempty"`
	Strategy     string `json:"strategy,omitempty"`
}

type LandBranchResult struct {
	Landed         bool   `json:"landed"`
	Revision       int64  `json:"revision"`
	AppliedCount   int    `json:"appliedCount"`
	TargetBranchID string `json:"targetBranchID"`
	SourceBranchID string `json:"sourceBranchID"`
}

type DeleteBranchResponse struct {
	Deleted bool   `json:"deleted"`
	ID      string `json:"id"`
}

type FileVersionEntry struct {
	ID              string           `json:"id"`
	FileSpaceID     string           `json:"fileSpaceID"`
	BranchID        string           `json:"branchID"`
	ItemID          string           `json:"itemID"`
	Version         int              `json:"version"`
	Revision        int64            `json:"revision"`
	Name            string           `json:"name"`
	ParentItemID    *string          `json:"parentItemID"`
	Kind            string           `json:"kind"`
	SizeBytes       *uint64          `json:"sizeBytes,omitempty"`
	ContentType     string           `json:"contentType,omitempty"`
	Mode            *uint32          `json:"mode,omitempty"`
	LinkTarget      string           `json:"linkTarget,omitempty"`
	ObjectKey       string           `json:"objectKey,omitempty"`
	ObjectETag      string           `json:"objectETag,omitempty"`
	ObjectVersionID string           `json:"objectVersionID,omitempty"`
	ContentSha256   string           `json:"contentSha256,omitempty"`
	ChunkSizeBytes  *uint64          `json:"chunkSizeBytes,omitempty"`
	Chunks          []map[string]any `json:"chunks,omitempty"`
	CreatedAt       string           `json:"createdAt"`
}

type ListVersionsResponse struct {
	ItemID   string             `json:"itemID"`
	BranchID string             `json:"branchID"`
	Versions []FileVersionEntry `json:"versions"`
}

type RevertVersionRequest struct {
	Path    string `json:"path"`
	Version int    `json:"version"`
	Branch  string `json:"branch,omitempty"`
}

type FileSpaceChange struct {
	Revision  int64          `json:"revision"`
	Operation string         `json:"operation"`
	ItemID    string         `json:"itemID"`
	Item      *FileSpaceItem `json:"item,omitempty"`
}

type ChangesResponse struct {
	Revision         int64             `json:"revision"`
	Changes          []FileSpaceChange `json:"changes"`
	HasMore          bool              `json:"hasMore"`
	SnapshotRequired bool              `json:"snapshotRequired,omitempty"`
}

type FileLockRecord struct {
	FileSpaceID string `json:"fileSpaceID"`
	BranchID    string `json:"branchID"`
	ItemID      string `json:"itemID"`
	OwnerID     string `json:"ownerID"`
	LockType    string `json:"lockType"`
	RangeStart  int64  `json:"rangeStart"`
	RangeEnd    int64  `json:"rangeEnd"`
	ExpiresAt   string `json:"expiresAt"`
	UpdatedAt   string `json:"updatedAt"`
}

type FileLockConflict struct {
	OwnerID    string `json:"ownerID"`
	LockType   string `json:"lockType"`
	RangeStart int64  `json:"rangeStart"`
	RangeEnd   int64  `json:"rangeEnd"`
	ExpiresAt  string `json:"expiresAt"`
}

type AcquireFileLockRequest struct {
	Path       string `json:"path"`
	Branch     string `json:"branch,omitempty"`
	OwnerID    string `json:"ownerID"`
	LockType   string `json:"lockType"`
	RangeStart int64  `json:"rangeStart"`
	RangeEnd   int64  `json:"rangeEnd"`
	TTLSeconds int    `json:"ttlSeconds,omitempty"`
}

type AcquireFileLockResponse struct {
	Lock     *FileLockRecord   `json:"lock,omitempty"`
	Conflict *FileLockConflict `json:"conflict,omitempty"`
}

type ReleaseFileLockRequest struct {
	Path    string `json:"path"`
	Branch  string `json:"branch,omitempty"`
	OwnerID string `json:"ownerID"`
}

type ReleaseFileLockResponse struct {
	Released bool `json:"released"`
}

type ListFileLocksResponse struct {
	Locks []FileLockRecord `json:"locks"`
}

type StatManyRequest struct {
	Paths  []string `json:"paths"`
	Branch string   `json:"branch,omitempty"`
}

type StatManyResult struct {
	Path   string         `json:"path"`
	Status int            `json:"status"`
	Item   *FileSpaceItem `json:"item,omitempty"`
	Error  string         `json:"error,omitempty"`
}

type StatManyResponse struct {
	Revision int64            `json:"revision"`
	BranchID string           `json:"branchID"`
	Results  []StatManyResult `json:"results"`
}

type SyncRequest struct {
	Branch string `json:"branch,omitempty"`
}

type SyncResponse struct {
	Synced   bool   `json:"synced"`
	Revision int64  `json:"revision"`
	BranchID string `json:"branchID"`
	SyncedAt string `json:"syncedAt"`
}

type LinkRequest struct {
	TargetPath string `json:"targetPath"`
	LinkPath   string `json:"linkPath"`
	Branch     string `json:"branch,omitempty"`
}

type WriteContentOptions struct {
	ContentType string
	Overwrite   *bool
	Offset      *int64
	Mkdirs      bool
	Mode        *uint32
}

type BranchConflict struct {
	Path   string `json:"path"`
	ItemID string `json:"itemID"`
	Reason string `json:"reason"`
}

type BranchConflictsResponse struct {
	SourceBranchID string           `json:"sourceBranchID"`
	TargetBranchID string           `json:"targetBranchID"`
	CanLand        bool             `json:"canLand"`
	Conflicts      []BranchConflict `json:"conflicts"`
	CreateCount    int              `json:"createCount"`
	UpdateCount    int              `json:"updateCount"`
	DeleteCount    int              `json:"deleteCount"`
}

type RegionsResponse struct {
	Regions                []string `json:"regions"`
	MultiZoneRegions       []string `json:"multiZoneRegions"`
	HighPerformanceRegions []string `json:"highPerformanceRegions"`
}

type CreateScopedKeyRequest struct {
	TeamID           string `json:"teamID,omitempty"`
	WorkspaceID      string `json:"workspaceID,omitempty"`
	FileSpaceID      string `json:"fileSpaceID,omitempty"`
	Name             string `json:"name"`
	Access           string `json:"access"`
	OwnerType        string `json:"ownerType,omitempty"`
	BranchID         string `json:"branchID,omitempty"`
	ExpiresInSeconds *int   `json:"expiresInSeconds,omitempty"`
}

type ScopedAccessKey struct {
	ID          string  `json:"id"`
	TeamID      string  `json:"teamID"`
	WorkspaceID string  `json:"workspaceID"`
	FileSpaceID *string `json:"fileSpaceID"`
	BranchID    *string `json:"branchID"`
	Name        string  `json:"name"`
	KeyPrefix   string  `json:"keyPrefix"`
	Access      string  `json:"access"`
	OwnerType   string  `json:"ownerType,omitempty"`
	ParentKeyID *string `json:"parentKeyID"`
	CreatedBy   string  `json:"createdBy"`
	CreatedAt   string  `json:"createdAt"`
	ExpiresAt   *string `json:"expiresAt"`
	RevokedAt   *string `json:"revokedAt"`
	LastUsedAt  *string `json:"lastUsedAt"`
	Secret      string  `json:"secret,omitempty"`
}

type ListScopedKeysResponse struct {
	Keys []ScopedAccessKey `json:"keys"`
}

type RevokeScopedKeyResponse struct {
	Revoked    bool     `json:"revoked"`
	ID         string   `json:"id"`
	RevokedIDs []string `json:"revokedIDs"`
}

type E2eeOwnerState struct {
	FileSpaceID       string  `json:"fileSpaceID"`
	OwnerFingerprint  *string `json:"ownerFingerprint"`
	SigningPublicKey  *string `json:"signingPublicKey"`
	SigningGeneration int     `json:"signingGeneration"`
}

type E2eeDeviceRecord struct {
	FileSpaceID       string  `json:"fileSpaceID"`
	DeviceFingerprint string  `json:"deviceFingerprint"`
	PublicKeyBase64   string  `json:"publicKeyBase64"`
	WrappedDriveKey   *string `json:"wrappedDriveKey,omitempty"`
	Status            string  `json:"status"`
	Access            string  `json:"access"`
	SigningGeneration int     `json:"signingGeneration"`
	RequestedBy       *string `json:"requestedBy"`
	GrantedBy         *string `json:"grantedBy"`
	CreatedAt         string  `json:"createdAt"`
	UpdatedAt         string  `json:"updatedAt"`
}

type E2eeInitRequest struct {
	OwnerFingerprint string `json:"ownerFingerprint"`
	SigningPublicKey string `json:"signingPublicKey"`
}

type E2eeDeviceRequestInput struct {
	DeviceFingerprint string `json:"deviceFingerprint"`
	PublicKeyBase64   string `json:"publicKeyBase64"`
	Access            string `json:"access,omitempty"`
}

type E2eeGrantInput struct {
	DeviceFingerprint string `json:"deviceFingerprint"`
	WrappedDriveKey   string `json:"wrappedDriveKey"`
	Access            string `json:"access"`
}

type E2eeRewrappedGrant struct {
	DeviceFingerprint string `json:"deviceFingerprint"`
	WrappedDriveKey   string `json:"wrappedDriveKey"`
}

type E2eeRotateSigningInput struct {
	SigningPublicKey string               `json:"signingPublicKey"`
	RewrappedGrants  []E2eeRewrappedGrant `json:"rewrappedGrants,omitempty"`
}

type E2eeDeviceResponse struct {
	Device  *E2eeDeviceRecord `json:"device,omitempty"`
	Request *E2eeDeviceRecord `json:"request,omitempty"`
}

type E2eeDevicesResponse struct {
	Devices []E2eeDeviceRecord `json:"devices"`
}

type APIError struct {
	StatusCode      int    `json:"-"`
	Code            string `json:"code,omitempty"`
	Message         string `json:"error,omitempty"`
	CurrentRevision *int64 `json:"currentRevision,omitempty"`
	CurrentVersion  *int   `json:"currentVersion,omitempty"`
}

func (e *APIError) Error() string {
	msg := strings.TrimSpace(e.Message)
	if msg == "" {
		msg = fmt.Sprintf("HTTP %d", e.StatusCode)
	}
	if e.Code != "" {
		return fmt.Sprintf("spaceapi: %s (%s, status %d)", msg, e.Code, e.StatusCode)
	}
	return fmt.Sprintf("spaceapi: %s (status %d)", msg, e.StatusCode)
}

type LoginCodeResponse struct {
	Email     string `json:"email"`
	ExpiresAt string `json:"expiresAt"`
	DevCode   string `json:"devCode,omitempty"`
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

type Workspace struct {
	ID        string `json:"id"`
	TeamID    string `json:"teamID"`
	Name      string `json:"name"`
	CreatedAt string `json:"createdAt"`
}

type AppConfig struct {
	AccountEmail string `json:"accountEmail"`
	TenantID     string `json:"tenantID"`
	WorkspaceID  string `json:"workspaceID"`
	Workspace    string `json:"workspace"`
	FileSpaceID  string `json:"fileSpaceID,omitempty"`
	FileSpace    string `json:"fileSpace,omitempty"`
	DeviceID     string `json:"deviceID,omitempty"`
	Bucket       string `json:"bucket,omitempty"`
	Region       string `json:"region,omitempty"`
	EndpointURL  string `json:"endpointURL,omitempty"`
	ObjectPrefix string `json:"objectPrefix,omitempty"`
}

type FileSpace struct {
	ID             string `json:"id"`
	TeamID         string `json:"teamID"`
	WorkspaceID    string `json:"workspaceID"`
	Name           string `json:"name"`
	CaseSensitive  *bool  `json:"caseSensitive,omitempty"`
	EncryptionMode string `json:"encryptionMode,omitempty"`
	KmsKeyArn      string `json:"kmsKeyArn,omitempty"`
	DekVersion     int    `json:"dekVersion,omitempty"`
	StorageClass   string `json:"storageClass,omitempty"`
	Region         string `json:"region,omitempty"`
	CreatedBy      string `json:"createdBy,omitempty"`
	CreatedAt      string `json:"createdAt"`
	PurgeAt        string `json:"purgeAt,omitempty"`
}

type FileSpaceWithAppConfig struct {
	FileSpace
	AppConfig AppConfig `json:"appConfig"`
}

type LoginTeam struct {
	Team      Team      `json:"team"`
	Workspace Workspace `json:"workspace"`
	AppConfig AppConfig `json:"appConfig"`
}

type LoginResponse struct {
	User             User        `json:"user"`
	Teams            []LoginTeam `json:"teams"`
	SessionToken     string      `json:"sessionToken,omitempty"`
	SessionExpiresAt string      `json:"sessionExpiresAt,omitempty"`
}

type TeamState struct {
	Team       Team                     `json:"team"`
	Workspaces []Workspace              `json:"workspaces"`
	FileSpaces []FileSpaceWithAppConfig `json:"fileSpaces"`
}

type CreateFileSpaceRequest struct {
	Name           string `json:"name"`
	DeviceID       string `json:"deviceID"`
	CaseSensitive  *bool  `json:"caseSensitive,omitempty"`
	EncryptionMode string `json:"encryptionMode,omitempty"`
	StorageClass   string `json:"storageClass,omitempty"`
	Region         string `json:"region,omitempty"`
}

type CreateFileSpaceResponse struct {
	FileSpace FileSpace `json:"fileSpace"`
	AppConfig AppConfig `json:"appConfig"`
}
