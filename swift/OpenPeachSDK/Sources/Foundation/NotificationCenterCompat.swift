import Foundation

#if os(WASI)

private final class _OpenPeachNotificationObserver: NSObject, @unchecked Sendable {
    let name: Notification.Name?
    let objectID: ObjectIdentifier?
    let block: @Sendable (Notification) -> Void

    init(
        name: Notification.Name?,
        object: Any?,
        block: @escaping @Sendable (Notification) -> Void
    ) {
        self.name = name
        if let obj = object as AnyObject? {
            self.objectID = ObjectIdentifier(obj)
        } else {
            self.objectID = nil
        }
        self.block = block
        super.init()
    }
}

private enum _OpenPeachNotificationStorage {
    // WASI is single-threaded; observers are keyed by NotificationCenter identity.
    nonisolated(unsafe) static var observers: [ObjectIdentifier: [_OpenPeachNotificationObserver]] = [:]
}

public extension NotificationCenter {
    @discardableResult
    func addObserver(
        forName name: Notification.Name?,
        object obj: Any?,
        queue: AnyObject? = nil,
        using block: @escaping @Sendable (Notification) -> Void
    ) -> any NSObjectProtocol {
        let token = _OpenPeachNotificationObserver(name: name, object: obj, block: block)
        let centerID = ObjectIdentifier(self)
        _OpenPeachNotificationStorage.observers[centerID, default: []].append(token)
        return token
    }

    func removeObserver(_ observer: Any) {
        guard let token = observer as? _OpenPeachNotificationObserver else { return }
        let centerID = ObjectIdentifier(self)
        _OpenPeachNotificationStorage.observers[centerID]?.removeAll { $0 === token }
    }

    func removeObserver(
        _ observer: Any,
        name aName: Notification.Name?,
        object anObject: Any?
    ) {
        guard let token = observer as? _OpenPeachNotificationObserver else { return }
        let centerID = ObjectIdentifier(self)
        let targetObjectID = (anObject as AnyObject?).map(ObjectIdentifier.init)
        _OpenPeachNotificationStorage.observers[centerID]?.removeAll { entry in
            guard entry === token else { return false }
            let nameMatches = aName == nil || entry.name == aName
            let objectMatches = targetObjectID == nil || entry.objectID == targetObjectID
            return nameMatches && objectMatches
        }
    }

    func post(_ notification: Notification) {
        let centerID = ObjectIdentifier(self)
        guard let snapshot = _OpenPeachNotificationStorage.observers[centerID], !snapshot.isEmpty else {
            return
        }
        let postedObjectID = (notification.object as AnyObject?).map(ObjectIdentifier.init)
        for entry in snapshot {
            if let expectedName = entry.name, expectedName != notification.name {
                continue
            }
            if let expectedObjectID = entry.objectID, expectedObjectID != postedObjectID {
                continue
            }
            entry.block(notification)
        }
    }

    func post(
        name aName: Notification.Name,
        object anObject: Any?,
        userInfo aUserInfo: [AnyHashable: Any]? = nil
    ) {
        post(Notification(name: aName, object: anObject, userInfo: aUserInfo))
    }
}

#endif
