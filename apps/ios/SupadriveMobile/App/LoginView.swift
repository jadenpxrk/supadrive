import SwiftUI

struct LoginView: View {
    @ObservedObject var model: AppModel

    @FocusState private var emailFocused: Bool

    var body: some View {
        ScrollView {
            VStack(spacing: SupadriveDesign.looseSpacing) {
                SupadriveMark()
                if model.codeRequested {
                    verifyStep
                } else {
                    emailStep
                }
            }
            .frame(maxWidth: 380)
            .frame(maxWidth: .infinity)
            .padding(.horizontal, SupadriveDesign.sectionSpacing)
            .padding(.vertical, 64)
        }
        .background(SupadriveDesign.pageBackground)
        .scrollDismissesKeyboard(.interactively)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden, for: .navigationBar)
    }

    private var emailStep: some View {
        VStack(spacing: SupadriveDesign.sectionSpacing) {
            LoginHeading(
                title: "Welcome to Supadrive",
                subtitle: "Log in to your account"
            )

            VStack(spacing: SupadriveDesign.standardSpacing) {
                TextField("Email address", text: $model.email)
                    .textContentType(.emailAddress)
                    .keyboardType(.emailAddress)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.continue)
                    .focused($emailFocused)
                    .onSubmit(requestCode)
                    .supadriveField(focused: emailFocused)

                Button("Continue", action: requestCode)
                    .buttonStyle(.supadrivePrimaryFull)
                    .disabled(model.email.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }

            LoginStatusMessage(status: model.status)
        }
    }

    private var verifyStep: some View {
        VStack(spacing: SupadriveDesign.sectionSpacing) {
            LoginHeading(
                title: "Verify your identity",
                subtitle: "We've sent an email with your code to \(model.email)"
            )

            VStack(spacing: SupadriveDesign.standardSpacing) {
                VerificationCodeField(code: $model.code)

                Button("Continue", action: verifyCode)
                    .buttonStyle(.supadrivePrimaryFull)
                    .disabled(model.code.count < 6)
            }

            LoginStatusMessage(status: model.status)

            VStack(spacing: SupadriveDesign.tightSpacing) {
                Button("Resend code", action: requestCode)
                Button("← Back", action: restartSignIn)
            }
            .buttonStyle(.supadriveGhost)
        }
    }

    private func requestCode() {
        emailFocused = false
        Task { await model.requestCode() }
    }

    private func verifyCode() {
        Task { await model.verifyCode() }
    }

    private func restartSignIn() {
        model.codeRequested = false
        model.code = ""
    }
}
