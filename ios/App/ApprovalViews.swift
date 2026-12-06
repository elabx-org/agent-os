import SwiftUI
import UIKit

/// Phone approval as a sheet of its own (More menu, a link, a notification)
struct ApprovalSheet: View {
    @Bindable var approval: PhoneApproval
    let accent: Color?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ApprovalScreen(approval: approval, accent: accent)
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) {
                        Button { dismiss() } label: { Label("Done", systemImage: "checkmark") }
                            .tint(accent)
                    }
                }
        }
    }
}

/// Presents the sheet from the app's root
struct ApprovalPresenter: ViewModifier {
    @Bindable var approval: PhoneApproval
    let accent: Color?

    func body(content: Content) -> some View {
        content.sheet(isPresented: $approval.showing, onDismiss: { approval.opened = nil }) {
            ApprovalSheet(approval: approval, accent: accent)
        }
    }
}

/// This iPhone's key, and the changes waiting for it
struct ApprovalScreen: View {
    @Bindable var approval: PhoneApproval
    let accent: Color?
    @State private var deviceName = UIDevice.current.name
    @State private var confirmRemove = false

    var body: some View {
        List {
            if let key = approval.key {
                enrolled(key)
            } else {
                notEnrolled
            }
            if approval.problem != nil || approval.note != nil {
                Section {
                    if let problem = approval.problem {
                        Text(problem)
                            .foregroundStyle(.red)
                            .textSelection(.enabled)
                    }
                    if let note = approval.note {
                        Text(note).foregroundStyle(.secondary)
                    }
                }
            }
            if approval.key != nil {
                waiting
            }
        }
        .navigationTitle("Phone approval")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await approval.refresh() }
        .task { await approval.refresh() }
        .navigationDestination(item: $approval.opened) { item in
            ApproveView(approval: approval, item: item, accent: accent)
        }
        .confirmationDialog("Remove the key from this iPhone?", isPresented: $confirmRemove, titleVisibility: .visible) {
            Button("Remove from this iPhone", role: .destructive) {
                Task { await approval.removeKey() }
            }
        } message: {
            Text("This iPhone stops being able to approve. Remove it on the server too, in Settings, Phone approval.")
        }
    }

    @ViewBuilder private var notEnrolled: some View {
        Section {
            Text("Owner changes made in AgentOS can wait for this iPhone to approve them with Face ID. The key is made in this iPhone's Secure Enclave and never leaves it.")
            if OwnerKey.isTest {
                Label("Test key (simulator)", systemImage: "hammer")
                    .foregroundStyle(.orange)
            }
            TextField("Name", text: $deviceName)
                .textInputAutocapitalization(.words)
                .autocorrectionDisabled()
        } footer: {
            Text("The name the server shows for this iPhone.")
        }
        Section {
            addButton
        }
    }

    @ViewBuilder private func enrolled(_ key: OwnerKeyInfo) -> some View {
        Section {
            switch approval.serverState {
            case .added(let name):
                LabeledContent("Device", value: name)
            case .notAdded:
                LabeledContent("Device", value: "Not added on this server")
            case .removed:
                LabeledContent("Device", value: "Removed on the server")
            case .off:
                LabeledContent("Device", value: "Phone approval is off on this server")
            case .unknown:
                LabeledContent("Device", value: approval.loading ? "Checking…" : "Not checked yet")
            }
            LabeledContent("Key", value: key.shortId)
                .monospaced()
            if key.test {
                Label("Test key (simulator)", systemImage: "hammer")
                    .foregroundStyle(.orange)
            }
        } footer: {
            if approval.serverState == .off {
                Text("Turn it on in AgentOS: Settings, Labs.")
            }
        }
        if approval.serverState == .notAdded || approval.serverState == .removed {
            Section {
                TextField("Name", text: $deviceName)
                    .textInputAutocapitalization(.words)
                    .autocorrectionDisabled()
                addButton
            }
        }
        Section {
            Button("Remove from this iPhone", role: .destructive) { confirmRemove = true }
                .disabled(approval.busy)
        }
    }

    private var addButton: some View {
        Button {
            Task { await approval.add(deviceName: deviceName) }
        } label: {
            HStack {
                Text("Add this iPhone")
                Spacer()
                if approval.busy { ProgressView() }
            }
        }
        .disabled(approval.busy)
        .tint(accent)
    }

    @ViewBuilder private var waiting: some View {
        Section {
            if approval.changes.isEmpty && approval.refused.isEmpty {
                Text(approval.loading ? "Checking…" : "Nothing is waiting.")
                    .foregroundStyle(.secondary)
            }
            ForEach(approval.changes) { item in
                Button {
                    approval.opened = item
                } label: {
                    ChangeRow(item: item)
                }
                .tint(.primary)
            }
            ForEach(approval.refused, id: \.self) { id in
                VStack(alignment: .leading, spacing: 6) {
                    Text("A change that doesn't check out")
                        .font(.body.weight(.semibold))
                    Text("What the server asks this iPhone to sign isn't what it describes, so it can't be approved here.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                    Button("Deny", role: .destructive) {
                        Task { await approval.deny(id: id) }
                    }
                    .disabled(approval.busy)
                }
            }
        } header: {
            Text("Waiting for this iPhone")
        } footer: {
            Text("Pull down to check again.")
        }
    }
}

/// One waiting change in the list
private struct ChangeRow: View {
    let item: PreparedApproval

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(item.description ?? "A change this app doesn't know: \(ApprovalText.visible(item.kind))")
                .font(.body.weight(.semibold))
                .multilineTextAlignment(.leading)
            HStack(spacing: 8) {
                Text(item.words.joined(separator: " "))
                    .foregroundStyle(.secondary)
                Spacer()
                if item.pending {
                    TimeLeft(until: item.expiresAt)
                        .foregroundStyle(.secondary)
                } else {
                    Text("Approved").foregroundStyle(.green)
                }
            }
            .font(.footnote)
        }
        .padding(.vertical, 2)
    }
}

/// "1:42 left", updated every second
private struct TimeLeft: View {
    let until: Date

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { context in
            let left = max(0, Int(until.timeIntervalSince(context.date).rounded(.up)))
            Text(left == 0 ? "Ran out of time" : "\(left / 60):\(String(format: "%02d", left % 60)) left")
                .monospacedDigit()
        }
    }
}

/// One change: what it does in the app's own words, the two words to
/// compare with the page that asked, who asked and the time left, then
/// Approve (Face ID) or Deny
struct ApproveView: View {
    let approval: PhoneApproval
    let item: PreparedApproval
    let accent: Color?
    @State private var confirmUnknown = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                description
                words
                VStack(alignment: .leading, spacing: 10) {
                    LabeledContent("Asked from", value: item.asker)
                    if item.pending {
                        LabeledContent("Time left") { TimeLeft(until: item.expiresAt) }
                    } else {
                        LabeledContent("Status", value: "Already approved")
                    }
                }
                .font(.subheadline)
                VStack(alignment: .leading, spacing: 2) {
                    Text("The server describes it as")
                    Text(item.serverSummary)
                }
                .font(.caption)
                .foregroundStyle(.secondary)
                .textSelection(.enabled)
                if let problem = approval.problem {
                    Text(problem)
                        .font(.footnote)
                        .foregroundStyle(.red)
                        .textSelection(.enabled)
                }
                buttons
            }
            .padding(20)
            .frame(maxWidth: 560, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .navigationTitle("Approve")
        .navigationBarTitleDisplayMode(.inline)
        .alert("Approve a change this app doesn't know?", isPresented: $confirmUnknown) {
            Button("Cancel", role: .cancel) {}
            Button("Approve") { Task { await approval.approve(item) } }
        } message: {
            Text("This version of AgentOS can't say in its own words what “\(ApprovalText.visible(item.kind))” does. Approve only if you know what you asked for.")
        }
    }

    @ViewBuilder private var description: some View {
        if let text = item.description {
            Text(text)
                .font(.title2.weight(.semibold))
                .fixedSize(horizontal: false, vertical: true)
        } else {
            VStack(alignment: .leading, spacing: 8) {
                Text("A change this app doesn't know: \(ApprovalText.visible(item.kind))")
                    .font(.title3.weight(.semibold))
                    .fixedSize(horizontal: false, vertical: true)
                ForEach(item.params) { param in
                    HStack(alignment: .firstTextBaseline) {
                        Text(param.name).foregroundStyle(.secondary)
                        Text(param.value).textSelection(.enabled)
                    }
                    .font(.footnote.monospaced())
                }
            }
        }
    }

    private var words: some View {
        VStack(spacing: 6) {
            Text("Check these match the screen that asked")
                .font(.subheadline)
                .foregroundStyle(.secondary)
            Text(item.words.joined(separator: " "))
                .font(.system(size: 40, weight: .bold, design: .rounded))
                .minimumScaleFactor(0.5)
                .lineLimit(1)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 20)
        .background(RoundedRectangle(cornerRadius: 16).fill(Color(uiColor: .secondarySystemBackground)))
        .accessibilityElement(children: .combine)
    }

    private var buttons: some View {
        VStack(spacing: 12) {
            Button {
                if item.description == nil {
                    confirmUnknown = true
                } else {
                    Task { await approval.approve(item) }
                }
            } label: {
                HStack {
                    Image(systemName: "faceid")
                    Text("Approve")
                    if approval.busy { ProgressView().padding(.leading, 4) }
                }
                .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.large)
            .tint(accent)
            .disabled(approval.busy || !item.pending)

            Button(role: .destructive) {
                Task { await approval.deny(id: item.id) }
            } label: {
                Text("Deny").frame(maxWidth: .infinity)
            }
            .buttonStyle(.bordered)
            .controlSize(.large)
            .disabled(approval.busy)
        }
    }
}
