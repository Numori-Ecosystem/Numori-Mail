import AuthenticationServices
import Capacitor
import UIKit

/// The provider's sign-in page in ASWebAuthenticationSession: the system's
/// browser sheet, with Safari's saved sessions, which the app cannot read
/// into. It catches the redirect to mail.numori.app:… itself, so no URL
/// scheme needs registering in Info.plist.
final class OAuthBrowser: NSObject, ASWebAuthenticationPresentationContextProviding {
    static let scheme = "mail.numori.app"

    private var session: ASWebAuthenticationSession?
    private weak var window: UIWindow?

    func authorize(_ call: CAPPluginCall, window: UIWindow?) {
        let address = call.getString("url") ?? ""
        guard address.hasPrefix("https://"), address.count <= 8192,
              call.getString("callbackScheme") == OAuthBrowser.scheme,
              let url = URL(string: address) else {
            call.reject("Invalid sign-in request")
            return
        }
        DispatchQueue.main.async {
            self.session?.cancel()
            self.window = window
            let session = ASWebAuthenticationSession(url: url, callbackURLScheme: OAuthBrowser.scheme) { [weak self] callback, error in
                self?.session = nil
                if let callback {
                    call.resolve(["url": callback.absoluteString])
                } else if let error = error as? ASWebAuthenticationSessionError, error.code == .canceledLogin {
                    call.reject("Sign-in was cancelled", "CANCELLED")
                } else {
                    call.reject(error?.localizedDescription ?? "Sign-in failed")
                }
            }
            session.presentationContextProvider = self
            self.session = session
            if !session.start() {
                self.session = nil
                call.reject("The sign-in page could not be opened")
            }
        }
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        window ?? UIApplication.shared.connectedScenes
            .compactMap { ($0 as? UIWindowScene)?.keyWindow }
            .first ?? ASPresentationAnchor()
    }
}
