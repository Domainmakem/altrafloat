
import 'dart:convert';

import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:crypto/crypto.dart';
import 'package:firebase_auth/firebase_auth.dart';

/// The delivery state used by the chat UI for outgoing messages.
enum ChatMessageStatus { sending, sent, delivered, read }

enum ChatServiceFailure {
  unauthenticated,
  unauthorized,
  notFound,
  invalidArgument,
  failedPrecondition,
  unavailable,
  unknown,
}

class ChatServiceException implements Exception {
  const ChatServiceException(this.failure, [this.message]);

  final ChatServiceFailure failure;
  final String? message;

  @override
  String toString() =>
      'ChatServiceException(${failure.name}${message == null ? '' : ': $message'})';
}

class ChatMessage {
  const ChatMessage({
    required this.id,
    required this.senderUid,
    required this.text,
    required this.createdAt,
    this.deliveredAt,
    this.readAt,
  });

  final String id;
  final String senderUid;
  final String text;
  final DateTime? createdAt;
  final DateTime? deliveredAt;
  final DateTime? readAt;

  ChatMessageStatus get status {
    if (readAt != null) return ChatMessageStatus.read;
    if (deliveredAt != null) return ChatMessageStatus.delivered;
    return ChatMessageStatus.sent;
  }

  factory ChatMessage.fromDocument(
    QueryDocumentSnapshot<Map<String, dynamic>> document,
  ) {
    final data = document.data();
    return ChatMessage(
      id: document.id,
      senderUid: data['senderUid'] as String? ?? '',
      text: data['text'] as String? ?? '',
      createdAt: _dateTimeFrom(data['createdAt']),
      deliveredAt: _dateTimeFrom(data['deliveredAt']),
      readAt: _dateTimeFrom(data['readAt']),
    );
  }
}

class ChatMessageCursor {
  const ChatMessageCursor._(this.document);

  final DocumentSnapshot<Map<String, dynamic>> document;
}

class ChatPage<T, C> {
  const ChatPage({
    required this.items,
    required this.nextCursor,
    required this.hasMore,
  });

  final List<T> items;
  final C? nextCursor;
  final bool hasMore;
}

/// Firestore-backed continuous chat for one Agent–Liquidity Officer pair.
///
/// Conversation:
/// conversations/{pairConversationId}
///
/// Messages:
/// conversations/{pairConversationId}/messages
///
/// The conversation ID is deterministic and independent of request ID or date.
/// Firebase Functions must create the conversation after a request is accepted.
/// The mobile client must never create or overwrite a conversation document.
class ChatService {
  ChatService({
    FirebaseFirestore? firestore,
    FirebaseAuth? auth,
    this.pageSize = 30,
  }) : _firestore = firestore ?? FirebaseFirestore.instance,
       _auth = auth ?? FirebaseAuth.instance {
    if (pageSize < 1 || pageSize > 100) {
      throw ArgumentError.value(
        pageSize,
        'pageSize',
        'Must be between 1 and 100.',
      );
    }
  }

  static final ChatService instance = ChatService();

  final FirebaseFirestore _firestore;
  final FirebaseAuth _auth;
  final int pageSize;

  CollectionReference<Map<String, dynamic>> _messages(
    String conversationId,
  ) =>
      _firestore
          .collection('conversations')
          .doc(conversationId)
          .collection('messages');

  /// Generates the permanent conversation ID.
  ///
  /// The order is fixed: Agent UID first, Liquidity Officer UID second.
  /// Firebase Functions must use this exact same format.
  static String conversationIdForPair({
    required String agentUid,
    required String loUid,
  }) {
    if (agentUid.trim().isEmpty ||
        loUid.trim().isEmpty ||
        agentUid == loUid) {
      throw const ChatServiceException(
        ChatServiceFailure.invalidArgument,
        'Valid, different Agent and Liquidity Officer UIDs are required.',
      );
    }

    final source = 'altrafloat_pair_v1|$agentUid|$loUid';
    return sha256.convert(utf8.encode(source)).toString();
  }

  /// Resolves an accepted request to its permanent pair conversation ID.
  ///
  /// This method does not create the conversation document.
  /// The trusted Firebase Function creates it. This method waits for that
  /// creation before allowing the chat screen to start listening.
  Future<String> ensureConversation(String requestId) async {
    final uid = _requireUser();

    if (requestId.trim().isEmpty) {
      throw const ChatServiceException(
        ChatServiceFailure.invalidArgument,
        'A request ID is required.',
      );
    }

    try {
      final requestSnapshot = await _firestore
          .collection('requests')
          .doc(requestId)
          .get();

      final request = requestSnapshot.data();

      if (!requestSnapshot.exists || request == null) {
        throw const ChatServiceException(
          ChatServiceFailure.notFound,
          'The request does not exist.',
        );
      }

      final agentUid = request['agentUid'];
      final loUid = request['loUid'];

      if (agentUid is! String ||
          loUid is! String ||
          (uid != agentUid && uid != loUid)) {
        throw const ChatServiceException(
          ChatServiceFailure.unauthorized,
          'The signed-in user is not a participant in this request.',
        );
      }

      if (request['status'] != 'accepted') {
        throw const ChatServiceException(
          ChatServiceFailure.failedPrecondition,
          'Chat is available only for accepted requests.',
        );
      }

      final conversationId = conversationIdForPair(
        agentUid: agentUid,
        loUid: loUid,
      );

      await _waitForConversation(
        conversationId: conversationId,
        agentUid: agentUid,
        loUid: loUid,
      );

      return conversationId;
    } on ChatServiceException {
      rethrow;
    } on FirebaseException catch (error) {
      throw _convertFirebaseError(error);
    } catch (error) {
      throw ChatServiceException(
        ChatServiceFailure.unknown,
        error.toString(),
      );
    }
  }

  Future<void> _waitForConversation({
    required String conversationId,
    required String agentUid,
    required String loUid,
  }) async {
    final conversationRef =
        _firestore.collection('conversations').doc(conversationId);

    const attempts = 20;
    const retryDelay = Duration(milliseconds: 300);

    for (var attempt = 0; attempt < attempts; attempt++) {
      try {
        final snapshot = await conversationRef.get();

        if (snapshot.exists) {
          _validatePairConversation(snapshot.data(), agentUid, loUid);
          return;
        }
      } on FirebaseException catch (error) {
        final canRetry = error.code == 'permission-denied' ||
            error.code == 'unavailable';

        if (!canRetry || attempt == attempts - 1) {
          rethrow;
        }
      }

      if (attempt < attempts - 1) {
        await Future.delayed(retryDelay);
      }
    }

    throw const ChatServiceException(
      ChatServiceFailure.failedPrecondition,
      'The permanent chat is taking longer than expected to become available. Please try again.',
    );
  }

  /// Accepts either a permanent conversation ID or a request ID.
  ///
  /// Request IDs are resolved to the permanent pair ID. All message
  /// operations then use that permanent ID.
  Future<String> _resolveConversationId(String idOrRequestId) async {
    final uid = _requireUser();

    if (idOrRequestId.trim().isEmpty) {
      throw const ChatServiceException(
        ChatServiceFailure.invalidArgument,
        'A request or conversation ID is required.',
      );
    }

    // SHA-256 IDs are exactly 64 lowercase hexadecimal characters.
    // Do not try to read a request ID as a conversation document.
    final isPairConversationId =
        RegExp(r'^[0-9a-f]{64}$').hasMatch(idOrRequestId);

    if (!isPairConversationId) {
      return ensureConversation(idOrRequestId);
    }

    try {
      final conversationSnapshot = await _firestore
          .collection('conversations')
          .doc(idOrRequestId)
          .get();

      if (!conversationSnapshot.exists) {
        throw const ChatServiceException(
          ChatServiceFailure.failedPrecondition,
          'The permanent chat is not available yet. Please try again shortly.',
        );
      }

      final data = conversationSnapshot.data();
      final agentUid = data?['agentUid'];
      final loUid = data?['loUid'];

      if (agentUid is! String || loUid is! String) {
        throw const ChatServiceException(
          ChatServiceFailure.failedPrecondition,
          'The conversation participant data is invalid.',
        );
      }

      if (uid != agentUid && uid != loUid) {
        throw const ChatServiceException(
          ChatServiceFailure.unauthorized,
          'You are not a participant in this conversation.',
        );
      }

      _validatePairConversation(data, agentUid, loUid);

      final expectedId = conversationIdForPair(
        agentUid: agentUid,
        loUid: loUid,
      );

      if (expectedId != idOrRequestId) {
        throw const ChatServiceException(
          ChatServiceFailure.failedPrecondition,
          'The conversation ID does not match its participants.',
        );
      }

      return idOrRequestId;
    } on ChatServiceException {
      rethrow;
    } on FirebaseException catch (error) {
      throw _convertFirebaseError(error);
    } catch (error) {
      throw ChatServiceException(
        ChatServiceFailure.unknown,
        error.toString(),
      );
    }
  }

  Stream<ChatPage<ChatMessage, ChatMessageCursor>> watchLatestMessages(
    String requestId,
  ) {
    _requireUser();

    return Stream<String>.fromFuture(
      _resolveConversationId(requestId),
    ).asyncExpand((conversationId) {
      return _messages(conversationId)
          .orderBy('createdAt', descending: true)
          .limit(pageSize)
          .snapshots()
          .map(_pageFromSnapshot);
    });
  }

  Future<ChatPage<ChatMessage, ChatMessageCursor>> loadOlderMessages(
    String requestId, {
    ChatMessageCursor? before,
  }) async {
    _requireUser();

    try {
      final conversationId = await _resolveConversationId(requestId);

      Query<Map<String, dynamic>> query = _messages(
        conversationId,
      ).orderBy('createdAt', descending: true);

      if (before != null) {
        query = query.startAfterDocument(before.document);
      }

      final snapshot = await query.limit(pageSize).get();
      return _pageFromSnapshot(snapshot);
    } on ChatServiceException {
      rethrow;
    } on FirebaseException catch (error) {
      throw _convertFirebaseError(error);
    } catch (error) {
      throw ChatServiceException(
        ChatServiceFailure.unknown,
        error.toString(),
      );
    }
  }

  Future<void> sendMessage({
    required String requestId,
    required String text,
  }) async {
    final uid = _requireUser();
    final normalizedText = text.trim();

    if (normalizedText.isEmpty || normalizedText.length > 4000) {
      throw const ChatServiceException(
        ChatServiceFailure.invalidArgument,
        'Message text must contain 1 to 4000 characters.',
      );
    }

    try {
      final conversationId = await _resolveConversationId(requestId);

      await _messages(conversationId).add({
        'senderUid': uid,
        'text': normalizedText,
        'createdAt': FieldValue.serverTimestamp(),
      });
    } on ChatServiceException {
      rethrow;
    } on FirebaseException catch (error) {
      throw _convertFirebaseError(error);
    } catch (error) {
      throw ChatServiceException(
        ChatServiceFailure.unknown,
        error.toString(),
      );
    }
  }

  Future<void> markDelivered({
    required String requestId,
    required String messageId,
  }) =>
      _markRecipientReceipt(
        requestId: requestId,
        messageId: messageId,
        receiptField: 'deliveredAt',
      );

  Future<void> markRead({
    required String requestId,
    required String messageId,
  }) =>
      _markRecipientReceipt(
        requestId: requestId,
        messageId: messageId,
        receiptField: 'readAt',
      );

  Future<void> _markRecipientReceipt({
    required String requestId,
    required String messageId,
    required String receiptField,
  }) async {
    final uid = _requireUser();

    try {
      final conversationId = await _resolveConversationId(requestId);

      final messageRef = _messages(conversationId).doc(messageId);
      final message = await messageRef.get();
      final data = message.data();

      if (!message.exists || data == null) {
        throw const ChatServiceException(
          ChatServiceFailure.notFound,
          'The message does not exist.',
        );
      }

      // Only the recipient may set a receipt. Firestore rules also enforce it.
      if (data['senderUid'] == uid || data[receiptField] != null) {
        return;
      }

      await messageRef.update({
        receiptField: FieldValue.serverTimestamp(),
      });
    } on ChatServiceException {
      rethrow;
    } on FirebaseException catch (error) {
      throw _convertFirebaseError(error);
    } catch (error) {
      throw ChatServiceException(
        ChatServiceFailure.unknown,
        error.toString(),
      );
    }
  }

  ChatPage<ChatMessage, ChatMessageCursor> _pageFromSnapshot(
    QuerySnapshot<Map<String, dynamic>> snapshot,
  ) {
    final documents = snapshot.docs;
    final hasMore = documents.length == pageSize;
    final cursor = documents.isEmpty
        ? null
        : ChatMessageCursor._(documents.last);

    // The query is newest-first; the page UI displays its list in reverse.
    return ChatPage(
      items: documents.reversed.map(ChatMessage.fromDocument).toList(),
      nextCursor: cursor,
      hasMore: hasMore,
    );
  }

  String _requireUser() {
    final uid = _auth.currentUser?.uid;

    if (uid == null || uid.isEmpty) {
      throw const ChatServiceException(
        ChatServiceFailure.unauthenticated,
        'A signed-in user is required to use chat.',
      );
    }

    return uid;
  }

  void _validatePairConversation(
    Map<String, dynamic>? data,
    String agentUid,
    String loUid,
  ) {
    final participants = data?['participantUids'];

    if (data == null ||
        data['agentUid'] != agentUid ||
        data['loUid'] != loUid ||
        participants is! List ||
        participants.length != 2 ||
        !participants.contains(agentUid) ||
        !participants.contains(loUid)) {
      throw const ChatServiceException(
        ChatServiceFailure.failedPrecondition,
        'The permanent conversation does not match the expected participants.',
      );
    }
  }

  ChatServiceException _convertFirebaseError(
    FirebaseException error,
  ) {
    final failure = switch (error.code) {
      'permission-denied' => ChatServiceFailure.unauthorized,
      'unauthenticated' => ChatServiceFailure.unauthenticated,
      'not-found' => ChatServiceFailure.notFound,
      'invalid-argument' => ChatServiceFailure.invalidArgument,
      'failed-precondition' => ChatServiceFailure.failedPrecondition,
      'unavailable' => ChatServiceFailure.unavailable,
      _ => ChatServiceFailure.unknown,
    };

    return ChatServiceException(
      failure,
      error.message ?? error.code,
    );
  }
}

DateTime? _dateTimeFrom(Object? value) {
  if (value is Timestamp) return value.toDate();
  if (value is DateTime) return value;
  return null;
}
