import SwiftUI

extension SupadriveAccountView {
    func filespaceBadge(_ title: String) -> some View {
        Text(title)
            .font(.system(size: 12, weight: .bold))
            .foregroundStyle(dashboardSecondaryText)
            .lineLimit(1)
            .truncationMode(.middle)
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .background(dashboardPanel2, in: Capsule())
    }

    var accountSetupDashboard: some View {
        VStack(alignment: .leading, spacing: 24) {
            VStack(alignment: .leading, spacing: 24) {
                VStack(alignment: .leading, spacing: 12) {
                    Text("Get started")
                        .font(.system(size: 32, weight: .medium))
                        .foregroundStyle(dashboardPrimaryText)
                        .lineLimit(2)
                        .minimumScaleFactor(0.86)
                        .fixedSize(horizontal: false, vertical: true)
                    Text("Use one email for Supadrive. Create a new workspace, or sign in if you already have one.")
                        .font(.system(size: 19, weight: .regular))
                        .foregroundStyle(dashboardSecondaryText)
                        .lineSpacing(4)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: 520, alignment: .leading)

            VStack(alignment: .leading, spacing: 18) {
                accountSetupForm
                firstRunMessage

                Text("Next, create a filespace. Supadrive connects /Volumes/<filespace> after a filespace is ready.")
                    .font(.system(size: 14, weight: .regular))
                    .foregroundStyle(dashboardMutedText)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: 760, alignment: .leading)
        }
        .frame(maxWidth: 860, alignment: .leading)
    }

    func dashboardField(title: String, placeholder: String, text: Binding<String>) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title)
                .font(.system(size: 14, weight: .medium))
                .foregroundStyle(dashboardSecondaryText)
            SupadriveDashboardTextField(placeholder: placeholder, text: text)
                .accessibilityLabel(title)
                .padding(.horizontal, 14)
                .frame(height: 48)
                .background(Color.white, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .stroke(dashboardBorder, lineWidth: 1)
                )
        }
    }

    var createFileSpaceBar: some View {
        HStack(spacing: 12) {
            SupadriveDashboardTextField(placeholder: "Name your filespace", text: $newFileSpaceName)
                .accessibilityLabel("Filespace name")
                .padding(.horizontal, 18)
                .frame(height: 52)
                .background(dashboardPanel2, in: Capsule())
                .overlay(Capsule().stroke(dashboardBorder, lineWidth: 1))
            Button {
                createFileSpace()
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: "plus.circle")
                    Text("Create filespace")
                }
                .font(.system(size: 17, weight: .bold))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 22)
                    .frame(height: 52)
                    .background(dashboardAccent, in: Capsule())
            }
            .buttonStyle(SupadriveDashboardPlainButtonStyle())
        }
        .frame(maxWidth: 560)
    }

    var fileSpaceEmptyState: some View {
        VStack(spacing: 26) {
            Spacer()
            filespaceDriveIllustration
            VStack(spacing: 14) {
                Text("Create your first filespace")
                    .font(.system(size: 34, weight: .bold))
                    .foregroundStyle(dashboardPrimaryText)
                    .multilineTextAlignment(.center)
                Text("Set up a shared space for your teammates to access, edit, and collaborate on files from anywhere in the world.")
                    .font(.system(size: 19, weight: .semibold))
                    .foregroundStyle(dashboardSecondaryText)
                    .multilineTextAlignment(.center)
                    .lineSpacing(3)
                    .frame(maxWidth: 700)
            }
            createFileSpaceBar
            Spacer()
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    var filespaceDriveIllustration: some View {
        ZStack {
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .fill(Color.white)
                .frame(width: 96, height: 112)
                .rotation3DEffect(.degrees(8), axis: (x: 1, y: 0, z: 0))
                .shadow(color: .black.opacity(0.28), radius: 18, y: 12)
            VStack(spacing: 16) {
                Image(systemName: "link")
                    .font(.system(size: 42, weight: .bold))
                    .foregroundStyle(Color(red: 0.44, green: 0.43, blue: 0.36))
                HStack(spacing: 8) {
                    Circle()
                        .fill(Color.white)
                        .frame(width: 9, height: 9)
                    Capsule()
                        .fill(Color.white.opacity(0.92))
                        .frame(width: 36, height: 8)
                }
                .padding(.top, 6)
                .padding(.bottom, 8)
                .frame(width: 86)
                .background(Color(red: 0.76, green: 0.75, blue: 0.65), in: RoundedRectangle(cornerRadius: 4, style: .continuous))
            }
        }
        .frame(width: 120, height: 132)
    }

    func fileSpaceDashboardRow(_ fileSpace: SupadriveAccountFileSpace) -> some View {
        HStack(spacing: 16) {
            Image(systemName: "externaldrive.fill")
                .font(.system(size: 22, weight: .semibold))
                .foregroundStyle(isSelected(fileSpace) ? .white : dashboardAccent)
                .frame(width: 52, height: 52)
                .background(isSelected(fileSpace) ? dashboardAccent : dashboardPanel2, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            VStack(alignment: .leading, spacing: 4) {
                Text(fileSpace.name)
                    .font(.system(size: 18, weight: .bold))
                    .foregroundStyle(dashboardPrimaryText)
                Text(isSelected(fileSpace) ? "Current filespace for this Mac" : "Available in \(config.workspace)")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(dashboardMutedText)
            }
            Spacer()
            Text(isSelected(fileSpace) ? "Selected" : "Ready")
                .font(.system(size: 13, weight: .bold))
                .foregroundStyle(isSelected(fileSpace) ? .white : dashboardSecondaryText)
                .padding(.horizontal, 12)
                .padding(.vertical, 7)
                .background(isSelected(fileSpace) ? dashboardAccent : dashboardPanel2, in: Capsule())
            if !isSelected(fileSpace) {
                Button {
                    controller.requestSelectFileSpace(fileSpace)
                } label: {
                    Text("Use")
                        .font(.system(size: 14, weight: .bold))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 16)
                        .frame(height: 34)
                        .background(dashboardAccent, in: Capsule())
                }
                .buttonStyle(SupadriveDashboardPlainButtonStyle())
            }
        }
        .padding(14)
        .background(isSelected(fileSpace) ? dashboardPanel2.opacity(0.95) : dashboardPanel1, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .stroke(isSelected(fileSpace) ? dashboardAccent.opacity(0.45) : dashboardBorder, lineWidth: 1)
        )
    }

    var userAvatar: some View {
            Text(initials)
                .font(.system(size: 13, weight: .bold))
            .foregroundStyle(.white)
            .frame(width: 34, height: 34)
            .background(dashboardAccent, in: Circle())
    }

    var userAvatarLarge: some View {
        Text(initials)
            .font(.system(size: 18, weight: .bold))
            .foregroundStyle(.white)
            .frame(width: 48, height: 48)
            .background(dashboardAccent, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .stroke(Color.white, lineWidth: 3)
            )
    }

}
