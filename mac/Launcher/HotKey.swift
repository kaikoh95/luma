import AppKit
import Carbon.HIToolbox

// Register specific shortcuts independently, without monitoring other key presses.
@MainActor
final class HotKey {
    static let conductorPressed = Notification.Name("local.luma.mac.conductor")
    static let pressed = Notification.Name("local.luma.mac.hotKey")
    static let historyPressed = Notification.Name("local.luma.mac.clipboardHistory")
    private var handler: EventHandlerRef?
    private var registrations: [EventHotKeyRef] = []

    func install() -> (toggle: Bool, history: Bool) {
        var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard),
                                 eventKind: UInt32(kEventHotKeyPressed))
        let result = InstallEventHandler(GetApplicationEventTarget(), { _, event, _ in
            var id = EventHotKeyID()
            guard GetEventParameter(event, EventParamName(kEventParamDirectObject),
                                      EventParamType(typeEventHotKeyID), nil,
                                      MemoryLayout<EventHotKeyID>.size, nil, &id) == noErr,
                  id.signature == 0x4C756D61, (1...3).contains(id.id) else {
                return OSStatus(eventNotHandledErr)
            }
            let key = id.id
            DispatchQueue.main.async {
                let name = key == 3 ? HotKey.conductorPressed : key == 2 ? HotKey.historyPressed : HotKey.pressed
                NotificationCenter.default.post(name:name, object:nil)
            }
            return noErr
        }, 1, &spec, nil, &handler)
        guard result == noErr else { return (false, false) }
        let toggle = register(id: 1, code: kVK_Space, modifiers: optionKey)
        let history = register(id: 2, code: kVK_ANSI_V, modifiers: optionKey | shiftKey)
        // If another app owns this combination, the View menu still works inside Luma.
        _ = register(id:3, code:kVK_ANSI_L, modifiers:cmdKey | shiftKey)
        return (toggle, history)
    }

    private func register(id: UInt32, code: Int, modifiers: Int) -> Bool {
        var key: EventHotKeyRef?
        let status = RegisterEventHotKey(UInt32(code), UInt32(modifiers),
                                         EventHotKeyID(signature: 0x4C756D61, id: id),
                                         GetApplicationEventTarget(), 0, &key)
        guard status == noErr, let key else { return false }
        registrations.append(key)
        return true
    }

    func remove() {
        for key in registrations { UnregisterEventHotKey(key) }
        registrations.removeAll()
        if let handler { RemoveEventHandler(handler) }
        handler = nil
    }
}
