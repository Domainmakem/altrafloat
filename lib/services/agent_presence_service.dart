import 'dart:async';

import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:firebase_auth/firebase_auth.dart';

class AgentPresenceService {
  AgentPresenceService({
    FirebaseFirestore? firestore,
    FirebaseAuth? auth,
  })  : _firestore = firestore ?? FirebaseFirestore.instance,
        _auth = auth ?? FirebaseAuth.instance;

  final FirebaseFirestore _firestore;
  final FirebaseAuth _auth;

  Timer? _heartbeat;
  bool _disposed = false;

  Future<void> _writeQueue = Future<void>.value();

  DocumentReference<Map<String, dynamic>>? get _presenceDocument {
    final uid = _auth.currentUser?.uid;
    if (uid == null) return null;

    return _firestore.collection('agentPresence').doc(uid);
  }

  Future<void> _queuePresenceWrite(
    DocumentReference<Map<String, dynamic>> document, {
    required bool online,
  }) {
    final operation = _writeQueue.then((_) async {
      await document.set({
        'uid': document.id,
        'role': 'Agent',
        'online': online,
        'lastSeen': FieldValue.serverTimestamp(),
      }, SetOptions(merge: true));
    });

    _writeQueue = operation.catchError((Object error) {
      // Allow later writes to continue if one write fails.
    });

    return operation;
  }

  Future<void> markOnline() async {
    if (_disposed) return;

    final document = _presenceDocument;
    if (document == null) return;

    _heartbeat ??= Timer.periodic(
      const Duration(minutes: 2),
      (_) {
        markOnline().catchError((Object error) {});
      },
    );

    await _queuePresenceWrite(document, online: true);
  }

  Future<void> markOffline() async {
    _heartbeat?.cancel();
    _heartbeat = null;

    final document = _presenceDocument;
    if (document == null) return;

    await _queuePresenceWrite(document, online: false);
  }

  void dispose() {
    _disposed = true;
    _heartbeat?.cancel();
    _heartbeat = null;
  }
}
