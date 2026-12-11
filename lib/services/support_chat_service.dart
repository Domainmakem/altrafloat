import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:firebase_auth/firebase_auth.dart';

/// Separate support chat between an Agent or Liquidity Officer and Admin.
/// This does not use the existing request-conversation collection.
class SupportChatService {
  SupportChatService({
    FirebaseFirestore? firestore,
    FirebaseAuth? auth,
  }) : _firestore = firestore ?? FirebaseFirestore.instance,
       _auth = auth ?? FirebaseAuth.instance;

  final FirebaseFirestore _firestore;
  final FirebaseAuth _auth;

  String get _uid {
    final uid = _auth.currentUser?.uid;
    if (uid == null || uid.isEmpty) {
      throw StateError('Please sign in to contact Admin.');
    }
    return uid;
  }

  DocumentReference<Map<String, dynamic>> _conversation(String uid) =>
      _firestore.collection('supportConversations').doc(uid);

  CollectionReference<Map<String, dynamic>> _messages(String uid) =>
      _conversation(uid).collection('messages');

  /// Checks the signed-in user's Firestore profile before creating a thread.
  Future<void> ensureConversation({required String role}) async {
    if (role != 'Agent' && role != 'Liquidity Officer') {
      throw ArgumentError('Unsupported support-chat role.');
    }

    final uid = _uid;

    final profileSnapshot = await _firestore
        .collection('users')
        .doc(uid)
        .get(const GetOptions(source: Source.server));

    final profile = profileSnapshot.data();

    if (!profileSnapshot.exists ||
        profile == null ||
        profile['uid'] != uid ||
        profile['role'] != role ||
        (role == 'Liquidity Officer' && profile['authorized'] != true)) {
      throw StateError('Your account is not authorized for support chat.');
    }

    final conversationRef = _conversation(uid);
    final existing = await conversationRef.get();

    if (existing.exists) {
      final data = existing.data();
      if (data == null || data['uid'] != uid || data['role'] != role) {
        throw StateError('The support conversation could not be verified.');
      }
      return;
    }

    await conversationRef.set({
      'uid': uid,
      'role': role,
      'status': 'open',
      'createdAt': FieldValue.serverTimestamp(),
      'updatedAt': FieldValue.serverTimestamp(),
      'lastMessage': '',
      'lastMessageAt': FieldValue.serverTimestamp(),
      'lastSenderUid': '',
      'lastMessageId': '',
    });
  }

  Stream<QuerySnapshot<Map<String, dynamic>>> watchMessages() {
    final uid = _uid;
    return _messages(uid)
        .orderBy('createdAt')
        .snapshots();
  }

  Future<void> sendMessage({
    required String role,
    required String text,
  }) async {
    final uid = _uid;
    final messageText = text.trim();

    if (messageText.isEmpty || messageText.length > 4000) {
      throw ArgumentError('Message must contain 1 to 4000 characters.');
    }

    await ensureConversation(role: role);

    final conversationRef = _conversation(uid);
    final messageRef = _messages(uid).doc();
    final batch = _firestore.batch();

    batch.set(messageRef, {
      'senderUid': uid,
      'senderRole': role,
      'text': messageText,
      'createdAt': FieldValue.serverTimestamp(),
    });

    batch.update(conversationRef, {
      'lastMessage': messageText,
      'lastMessageAt': FieldValue.serverTimestamp(),
      'lastSenderUid': uid,
      'lastMessageId': messageRef.id,
      'updatedAt': FieldValue.serverTimestamp(),
    });

    await batch.commit();
  }

  static final SupportChatService instance = SupportChatService();
}
