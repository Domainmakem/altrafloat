import 'package:cloud_firestore/cloud_firestore.dart';

class AppNotification {
  final String id;
  final String title;
  final String body;
  final String eventType;
  final String requestId;
  final String senderUid;
  final bool isRead;
  final DateTime? createdAt;

  const AppNotification({
    required this.id,
    required this.title,
    required this.body,
    required this.eventType,
    required this.requestId,
    required this.senderUid,
    required this.isRead,
    required this.createdAt,
  });

  factory AppNotification.fromDocument(
    QueryDocumentSnapshot<Map<String, dynamic>> document,
  ) {
    final data = document.data();
    final createdAt = data['createdAt'];

    return AppNotification(
      id: document.id,
      title: data['title'] is String ? data['title'] as String : 'Notification',
      body: data['body'] is String ? data['body'] as String : '',
      eventType: data['eventType'] is String
          ? data['eventType'] as String
          : '',
      requestId: data['requestId'] is String
          ? data['requestId'] as String
          : '',
      senderUid: data['senderUid'] is String
          ? data['senderUid'] as String
          : '',
      isRead: data['isRead'] == true,
      createdAt: createdAt is Timestamp ? createdAt.toDate() : null,
    );
  }
}

class NotificationService {
  NotificationService._();

  static final NotificationService instance = NotificationService._();

  static const int _maxNotifications = 30;

  final FirebaseFirestore _firestore = FirebaseFirestore.instance;

  CollectionReference<Map<String, dynamic>> get _notifications =>
      _firestore.collection('notifications');

  Stream<List<AppNotification>> watchForRecipient(String recipientUid) {
    return _notifications
        .where('recipientUid', isEqualTo: recipientUid)
        .limit(_maxNotifications)
        .snapshots()
        .map((snapshot) {
          final notifications =
              snapshot.docs.map(AppNotification.fromDocument).toList();

          notifications.sort((first, second) {
            final firstDate = first.createdAt;
            final secondDate = second.createdAt;

            if (firstDate == null) return secondDate == null ? 0 : 1;
            if (secondDate == null) return -1;

            return secondDate.compareTo(firstDate);
          });

          return notifications;
        });
  }

  Stream<int> watchUnreadCount(String recipientUid) {
    return _notifications
        .where('recipientUid', isEqualTo: recipientUid)
        .where('isRead', isEqualTo: false)
        .snapshots()
        .map((snapshot) => snapshot.size);
  }

  DocumentReference<Map<String, dynamic>> newNotificationReference() {
    return _notifications.doc();
  }

  void addToBatch({
    required WriteBatch batch,
    required DocumentReference<Map<String, dynamic>> reference,
    required String recipientUid,
    required String senderUid,
    required String eventType,
    required String requestId,
    required String title,
    required String body,
    String? messageId,
  }) {
    final data = <String, dynamic>{
      'recipientUid': recipientUid,
      'senderUid': senderUid,
      'eventType': eventType,
      'requestId': requestId,
      'title': title,
      'body': body,
      'createdAt': FieldValue.serverTimestamp(),
      'isRead': false,
    };

    if (messageId != null) {
      data['messageId'] = messageId;
    }

    batch.set(reference, data);
  }

  Future<void> markAsRead(String notificationId) async {
    await _notifications.doc(notificationId).update({
      'isRead': true,
      'readAt': FieldValue.serverTimestamp(),
    });
  }
}
