import AppKit
import SwiftUI
import UniformTypeIdentifiers

struct SupadriveSpotlightView: View {
    let config: SupadriveAppConfig
    let commandCenter: SupadriveSpotlightCommandCenter
    let onClose: () -> Void
    let onResultAction: () -> Void

    @State private var query = ""
    @State private var rows: [SupadriveSearchResult] = []
    @State private var selectedIndex = 0
    @State private var status = "Search Supadrive files."
    @State private var isLoading = false
    @State private var searchTask: Task<Void, Never>?
    @FocusState private var focused: Bool
    @Environment(\.colorScheme) private var colorScheme

    private var selected: SupadriveSearchResult? {
        guard rows.indices.contains(selectedIndex) else { return rows.first }
        return rows[selectedIndex]
    }

    var body: some View {
        VStack(spacing: 0) {
            searchHeader
            Divider()
                .opacity(colorScheme == .dark ? 0.35 : 0.65)
            resultContent
            footer
        }
        .frame(width: 760, height: 560)
        .background(panelBackground, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
        .onAppear {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) {
                focused = true
            }
            installCommandHandlers()
            scheduleSearch()
        }
        .onDisappear {
            commandCenter.reset()
            searchTask?.cancel()
        }
        .onChange(of: query) { _, _ in
            selectedIndex = 0
            scheduleSearch()
        }
        .onMoveCommand { direction in
            switch direction {
            case .down:
                selectNext()
            case .up:
                selectPrevious()
            default:
                break
            }
        }
        .onExitCommand {
            onClose()
        }
    }

    private var searchHeader: some View {
        HStack(spacing: 14) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 24, weight: .medium))
                .foregroundStyle(.secondary)
                .frame(width: 30)
            TextField("Search files", text: $query)
                .textFieldStyle(.plain)
                .font(.system(size: 28, weight: .regular))
                .focused($focused)
                .onSubmit { openSelected() }
            if isLoading {
                ProgressView()
                    .controlSize(.small)
                    .frame(width: 22)
            } else if !query.isEmpty {
                Button {
                    query = ""
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.system(size: 18))
                        .foregroundStyle(.tertiary)
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.horizontal, 22)
        .padding(.vertical, 18)
    }

    @ViewBuilder
    private var resultContent: some View {
        if isLoading && rows.isEmpty {
            SupadriveSpotlightStateView(
                symbol: "clock",
                title: "Searching Supadrive",
                message: "Looking through your Supadrive file list. Files are not opened."
            )
        } else if rows.isEmpty {
            SupadriveSpotlightStateView(
                symbol: query.isEmpty ? "folder" : "magnifyingglass",
                title: query.isEmpty ? "Start typing to search Supadrive" : "No matching files",
                message: query.isEmpty ? "Search by name, folder, type, size, date, workspace, or source." : "No Supadrive files matched this query."
            )
        } else {
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(spacing: 6) {
                        ForEach(Array(rows.enumerated()), id: \.element.id) { index, row in
                            SupadriveSearchResultRow(
                                row: row,
                                isSelected: index == selectedIndex
                            )
                            .id(index)
                            .contentShape(Rectangle())
                            .onTapGesture {
                                selectedIndex = index
                            }
                            .onTapGesture(count: 2) {
                                selectedIndex = index
                                openSelected()
                            }
                        }
                    }
                    .padding(12)
                }
                .onChange(of: selectedIndex) { _, newValue in
                    withAnimation(.easeOut(duration: 0.12)) {
                        proxy.scrollTo(newValue, anchor: .center)
                    }
                }
            }
        }
    }

    private var footer: some View {
        HStack(spacing: 12) {
            Text(status)
                .lineLimit(1)
                .truncationMode(.middle)
            Spacer()
            keyboardHint("↑↓", "Select")
            keyboardHint("↩", "Open")
            keyboardHint("⌘↩", "Reveal")
            keyboardHint("esc", "Close")
        }
        .font(.caption)
        .foregroundStyle(.secondary)
        .padding(.horizontal, 16)
        .padding(.vertical, 11)
        .background(Color.primary.opacity(colorScheme == .dark ? 0.07 : 0.035))
    }

    private func keyboardHint(_ key: String, _ action: String) -> some View {
        HStack(spacing: 4) {
            Text(key)
                .font(.system(.caption, design: .monospaced))
                .padding(.horizontal, 5)
                .padding(.vertical, 2)
                .background(Color.primary.opacity(colorScheme == .dark ? 0.12 : 0.08), in: RoundedRectangle(cornerRadius: 4))
            Text(action)
        }
    }

    private var panelBackground: Color {
        colorScheme == .dark ?
            Color(red: 0.12, green: 0.12, blue: 0.13).opacity(0.98) :
            Color(red: 0.97, green: 0.97, blue: 0.96).opacity(0.98)
    }

    private func scheduleSearch() {
        searchTask?.cancel()
        let trimmedQuery = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedQuery.isEmpty else {
            rows = []
            selectedIndex = 0
            status = "Search Supadrive files."
            isLoading = false
            return
        }
        isLoading = true
        let namespacePath = config.namespacePath
        let mountPath = config.mountPath
        let query = trimmedQuery
        searchTask = Task {
            try? await Task.sleep(nanoseconds: 60_000_000)
            guard !Task.isCancelled else { return }
            let result = Result {
                try SupadriveMetadataSearch.search(namespacePath: namespacePath, mountPath: mountPath, query: query)
            }
            await MainActor.run {
                guard !Task.isCancelled else { return }
                isLoading = false
                switch result {
                case .success(let matches):
                    rows = matches
                    selectedIndex = matches.isEmpty ? 0 : min(selectedIndex, matches.count - 1)
                    status = "\(matches.count) result\(matches.count == 1 ? "" : "s")"
                case .failure(let error):
                    rows = []
                    selectedIndex = 0
                    status = "Search failed: \(error.localizedDescription)"
                }
            }
        }
    }

    private func installCommandHandlers() {
        commandCenter.close = {
            onClose()
        }
        commandCenter.selectNext = {
            selectNext()
        }
        commandCenter.selectPrevious = {
            selectPrevious()
        }
        commandCenter.openSelected = {
            openSelected()
        }
        commandCenter.revealSelected = {
            revealSelected()
        }
    }

    private func selectNext() {
        guard !rows.isEmpty else { return }
        selectedIndex = min(selectedIndex + 1, rows.count - 1)
    }

    private func selectPrevious() {
        guard !rows.isEmpty else { return }
        selectedIndex = max(selectedIndex - 1, 0)
    }

    private func openSelected() {
        guard let selected else { return }
        NSWorkspace.shared.open(selected.openURL)
        status = "Opened \(selected.openURL.path)"
        onResultAction()
    }

    private func revealSelected() {
        guard let selected else { return }
        NSWorkspace.shared.activateFileViewerSelecting([selected.openURL])
        status = "Revealed \(selected.name)"
        onResultAction()
    }
}

struct SupadriveSpotlightStateView: View {
    let symbol: String
    let title: String
    let message: String

    var body: some View {
        VStack(spacing: 12) {
            Image(systemName: symbol)
                .font(.system(size: 34, weight: .regular))
                .foregroundStyle(.tertiary)
            Text(title)
                .font(.headline)
            Text(message)
                .font(.callout)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .frame(maxWidth: 420)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .padding(24)
    }
}

struct SupadriveSearchResultRow: View {
    let row: SupadriveSearchResult
    let isSelected: Bool
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        HStack(spacing: 13) {
            Image(nsImage: row.icon)
                .resizable()
                .frame(width: 34, height: 34)
                .shadow(color: .black.opacity(0.16), radius: 2, y: 1)
            VStack(alignment: .leading, spacing: 4) {
                Text(row.name)
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(isSelected ? .white : .primary)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Text(row.path)
                    .font(.system(size: 12))
                    .foregroundStyle(isSelected ? .white.opacity(0.76) : .secondary)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
            Spacer(minLength: 12)
            VStack(alignment: .trailing, spacing: 6) {
                Text(ByteCountFormatter.string(fromByteCount: row.logicalSizeBytes, countStyle: .file))
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(isSelected ? .white : .secondary)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(badgeBackground, in: Capsule())
                Text(row.statusText)
                    .font(.system(size: 10, weight: .medium))
                    .foregroundStyle(isSelected ? Color.white.opacity(0.78) : Color.secondary.opacity(0.72))
                    .lineLimit(1)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(rowBackground, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }

    private var rowBackground: Color {
        if isSelected { return Color.accentColor }
        return Color.primary.opacity(colorScheme == .dark ? 0.055 : 0.035)
    }

    private var badgeBackground: Color {
        if isSelected { return Color.white.opacity(0.18) }
        return Color.primary.opacity(colorScheme == .dark ? 0.10 : 0.07)
    }
}

struct SupadriveSearchResult: Identifiable {
    let id: String
    let name: String
    let path: String
    let type: String
    let extensionName: String
    let logicalSizeBytes: Int64
    let modifiedTime: String
    let workspace: String
    let source: String
    let openURL: URL

    var statusText: String {
        extensionName.isEmpty ? type : extensionName.uppercased()
    }

    var icon: NSImage {
        if !extensionName.isEmpty, let type = UTType(filenameExtension: extensionName) {
            return NSWorkspace.shared.icon(for: type)
        }
        if let type = UTType(mimeType: type) {
            return NSWorkspace.shared.icon(for: type)
        }
        return NSWorkspace.shared.icon(for: .data)
    }
}

enum SupadriveMetadataSearch {
    static func search(namespacePath: String, mountPath: String, query: String) throws -> [SupadriveSearchResult] {
        let data = try Data(contentsOf: URL(fileURLWithPath: namespacePath))
        let namespace = try JSONDecoder().decode(SupadriveNamespace.self, from: data)
        let terms = query.lowercased().split(separator: " ").map(String.init)
        var seenPaths = Set<String>()
        var results: [SupadriveSearchResult] = []
        for file in namespace.files {
            let normalizedPath = normalizePath(file.path)
            guard !normalizedPath.hasPrefix("/._") && !normalizedPath.contains("/._") else {
                continue
            }
            guard seenPaths.insert(normalizedPath.lowercased()).inserted else {
                continue
            }
            let searchable = [
                file.name,
                normalizedPath,
                file.extensionName,
                file.type,
                "\(file.logicalSizeBytes)",
                file.modifiedTime,
                file.workspace,
                file.source
            ].joined(separator: " ").lowercased()
            guard terms.isEmpty || terms.allSatisfy({ searchable.contains($0) }) else {
                continue
            }
            let openPath = URL(fileURLWithPath: mountPath, isDirectory: true)
                .appendingPathComponent(String(normalizedPath.dropFirst()))
            results.append(SupadriveSearchResult(
                id: normalizedPath,
                name: file.name,
                path: normalizedPath,
                type: file.type,
                extensionName: file.extensionName,
                logicalSizeBytes: file.logicalSizeBytes,
                modifiedTime: file.modifiedTime,
                workspace: file.workspace.isEmpty ? namespace.workspace : file.workspace,
                source: file.source,
                openURL: openPath
            ))
        }
        return results.sorted { lhs, rhs in
            let leftScore = score(lhs, terms: terms)
            let rightScore = score(rhs, terms: terms)
            if leftScore != rightScore {
                return leftScore < rightScore
            }
            return lhs.path.localizedStandardCompare(rhs.path) == .orderedAscending
        }
    }

    private static func normalizePath(_ path: String) -> String {
        let pieces = path.split(separator: "/").map(String.init)
        guard !pieces.isEmpty else { return "/" }
        return "/" + pieces.joined(separator: "/")
    }

    private static func score(_ result: SupadriveSearchResult, terms: [String]) -> Int {
        guard let first = terms.first else { return 0 }
        let name = result.name.lowercased()
        let path = result.path.lowercased()
        if name == first { return 0 }
        if name.hasPrefix(first) { return 1 }
        if path.hasPrefix("/" + first) { return 2 }
        if name.contains(first) { return 3 }
        if path.contains(first) { return 4 }
        return 5
    }
}

struct SupadriveNamespace: Decodable {
    let workspace: String
    let files: [SupadriveNamespaceFile]
}

struct SupadriveNamespaceFile: Decodable {
    let path: String
    let logicalSizeBytes: Int64
    let modifiedTime: String
    let workspace: String
    let source: String
    let type: String

    var name: String {
        URL(fileURLWithPath: path).lastPathComponent
    }

    var extensionName: String {
        URL(fileURLWithPath: path).pathExtension
    }
}
