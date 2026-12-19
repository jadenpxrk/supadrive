package tui

import (
	"fmt"
	"strings"
)

const helpText = `Keys
  d  drives        m  mounts        F  files of the selected drive
  K  access keys   w  switch workspace   ?  help   q / Ctrl+C  quit (mounts keep running)
  j/k or arrows    move the selection

Drives
  Enter  mount read-write   M  mount read-only   /  filter   n  new drive
  b      branches           r  refresh

Branches:  c create   f conflicts   l land   r refresh   Esc back
Mounts:    u unmount   t trim cache   p prefetch metadata   r refresh
Files:     Enter open folder or preview text   Backspace parent folder   Esc back
Keys:      c create   x revoke (also revokes child keys)   r refresh
Forms:     Tab or arrows move between fields   Enter next or submit   Esc cancel

Press any key to close help.`

var viewNames = map[View]string{
	ViewLogin:      "Sign in",
	ViewDrives:     "Drives",
	ViewWorkspaces: "Workspaces",
	ViewBranches:   "Branches",
	ViewMounts:     "Mounts",
	ViewFiles:      "Files",
	ViewKeys:       "Access keys",
}

func (m *Model) View() string {
	var b strings.Builder
	fmt.Fprintf(&b, "Supadrive | %s", viewNames[m.view])
	if m.view != ViewLogin {
		fmt.Fprintf(&b, " | workspace %s", m.workspaceName())
	}
	b.WriteString("\n\n")
	switch {
	case m.help:
		b.WriteString(helpText)
		b.WriteString("\n")
	case m.form != nil:
		m.renderForm(&b)
	default:
		m.renderView(&b)
	}
	if m.status != "" {
		fmt.Fprintf(&b, "\n%s\n", m.status)
	}
	if m.err != "" {
		fmt.Fprintf(&b, "\nError: %s\n", m.err)
	}
	return b.String()
}

func (m *Model) workspaceName() string {
	for _, w := range m.workspaces {
		if w.workspaceID == m.workspaceID {
			return w.workspaceName
		}
	}
	return m.workspaceID
}

func (m *Model) renderForm(b *strings.Builder) {
	fmt.Fprintf(b, "%s\n\n", m.form.title)
	for i, f := range m.form.fields {
		marker := "  "
		if i == m.form.focus {
			marker = "> "
		}
		value := f.value
		if f.secret {
			value = strings.Repeat("*", len([]rune(value)))
		}
		fmt.Fprintf(b, "%s%s: %s\n", marker, f.label, value)
	}
	b.WriteString("\nEnter next or submit | Tab move | Esc cancel\n")
}

func (m *Model) row(b *strings.Builder, i int, text string) {
	marker := "  "
	if i == m.cursor {
		marker = "> "
	}
	b.WriteString(strings.TrimRight(marker+text, " ") + "\n")
}

func (m *Model) renderView(b *strings.Builder) {
	switch m.view {
	case ViewLogin:
		b.WriteString("Enter  sign in with email\nk      sign in with an access key\nq      quit\n")
	case ViewDrives:
		if m.filtering || m.filter != "" {
			fmt.Fprintf(b, "Filter: %s\n\n", m.filter)
		}
		drives := m.visibleDrives()
		if len(drives) == 0 {
			b.WriteString("No drives. Press n to create one.\n")
		}
		for i, d := range drives {
			m.row(b, i, fmt.Sprintf("%-30s %-16s %-12s %s", d.Name, d.StorageClass, d.EncryptionMode, d.Region))
		}
		b.WriteString("\nEnter mount | M read-only | / filter | n new | b branches | F files | w workspace | ? help\n")
	case ViewWorkspaces:
		for i, w := range m.workspaces {
			m.row(b, i, fmt.Sprintf("%s / %s", w.teamName, w.workspaceName))
		}
		b.WriteString("\nEnter switch | Esc back\n")
	case ViewBranches:
		if m.drive != nil {
			fmt.Fprintf(b, "Drive %s\n\n", m.drive.Name)
		}
		for i, br := range m.branches {
			m.row(b, i, fmt.Sprintf("%-30s base %d head %d", br.ID, br.BaseRevision, br.HeadRevision))
		}
		b.WriteString("\nc create | f conflicts | l land | r refresh | Esc back\n")
	case ViewMounts:
		if len(m.mounts) == 0 {
			b.WriteString("No active mounts.\n")
		}
		for i, mt := range m.mounts {
			mode := "rw"
			if mt.ReadOnly {
				mode = "ro"
			}
			m.row(b, i, fmt.Sprintf("%-30s %-12s %s pending %d B cache %d B", mt.Mountpoint, mt.Status, mode, mt.PendingBytes, mt.CacheBytes))
			if mt.ObserveURL != "" {
				fmt.Fprintf(b, "    observe %s\n", mt.ObserveURL)
			}
			if mt.HostURL != "" {
				fmt.Fprintf(b, "    host %s\n", mt.HostURL)
			}
			if len(mt.AccessCutoffs) > 0 {
				fmt.Fprintf(b, "    access cutoffs %s\n", strings.Join(mt.AccessCutoffs, ", "))
			}
		}
		b.WriteString("\nu unmount | t trim | p prefetch | r refresh\n")
	case ViewFiles:
		if m.previewName != "" {
			fmt.Fprintf(b, "%s\n\n%s\n\nBackspace close preview\n", m.previewName, m.preview)
			return
		}
		name := ""
		if m.drive != nil {
			name = m.drive.Name
		}
		fmt.Fprintf(b, "%s:%s\n\n", name, m.filesPath)
		if len(m.files) == 0 {
			b.WriteString("Empty folder.\n")
		}
		for i, it := range m.files {
			label := it.Name
			if it.Kind == "folder" {
				label += "/"
			}
			size := ""
			if it.SizeBytes != nil {
				size = fmt.Sprintf("%d B", *it.SizeBytes)
			}
			m.row(b, i, fmt.Sprintf("%-40s %s", label, size))
		}
		b.WriteString("\nEnter open | Backspace parent | Esc back\n")
	case ViewKeys:
		if len(m.keys) == 0 {
			b.WriteString("No access keys.\n")
		}
		for i, k := range m.keys {
			state := "active"
			if k.RevokedAt != nil {
				state = "revoked"
			}
			m.row(b, i, fmt.Sprintf("%-24s %-6s %-12s %s %s", k.Name, k.Access, k.KeyPrefix, k.ID, state))
		}
		b.WriteString("\nc create | x revoke | r refresh\n")
	}
}
