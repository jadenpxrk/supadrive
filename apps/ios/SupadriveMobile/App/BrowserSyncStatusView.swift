import SwiftUI

struct BrowserSyncStatusView: View {
    let state: BrowserTransferState
    let revision: Int64?

    var body: some View {
        HStack(spacing: SupadriveDesign.standardSpacing) {
            statusIcon
                .frame(width: 20)

            VStack(alignment: .leading, spacing: SupadriveDesign.tightSpacing) {
                HStack(spacing: SupadriveDesign.compactSpacing) {
                    Text(title)
                        .font(.footnote)
                        .foregroundStyle(SupadriveDesign.primaryText)
                        .lineLimit(1)
                    if case .uploading(_, let fraction) = state {
                        Spacer(minLength: 0)
                        Text(fraction.formatted(.percent.precision(.fractionLength(0))))
                            .font(.caption.monospacedDigit())
                            .foregroundStyle(SupadriveDesign.secondaryText)
                    }
                }

                if case .uploading(_, let fraction) = state {
                    ProgressView(value: min(max(fraction, 0), 1))
                        .progressViewStyle(.linear)
                        .tint(SupadriveDesign.accent)
                } else if let revision, state == .idle {
                    Text("Revision \(revision)")
                        .font(.caption)
                        .foregroundStyle(SupadriveDesign.secondaryText)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, SupadriveDesign.screenPadding)
        .padding(.vertical, SupadriveDesign.contentPadding)
        .supadriveCard(radius: 0)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var statusIcon: some View {
        if state.active {
            ProgressView()
                .controlSize(.small)
        } else {
            Image(systemName: "checkmark.circle.fill")
                .foregroundStyle(SupadriveDesign.success)
        }
    }

    private var title: String {
        switch state {
        case .idle: "Up to date"
        case .refreshing: "Checking for changes"
        case .uploading(let name, _): "Uploading \(name)"
        case .finalizing(let name): "Finishing \(name)"
        case .downloading(let name): "Preparing \(name)"
        }
    }
}
