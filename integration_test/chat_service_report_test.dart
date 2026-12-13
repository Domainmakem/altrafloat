import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:firebase_core/firebase_core.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';

import '../lib/services/chat_service.dart';

const projectId = 'demo-altrafloat-moderation';
const requestId = 'accepted-request-001';
const password = 'AltraFloatTest!2026';

const agentEmail = 'agent-report-test@example.test';
const loEmail = 'officer-report-test@example.test';
const outsiderEmail = 'outsider-report-test@example.test';

const agentMessageId = 'message-agent-report';
const loMessageId = 'message-lo-report';

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  late FirebaseAuth auth;
  late FirebaseFirestore db;
  late ChatService service;

  setUpAll(() async {
    final app = await Firebase.initializeApp(
      options: const FirebaseOptions(
        apiKey: 'fake-api-key',
        appId: '1:1234567890:android:abcdef123456',
        messagingSenderId: '1234567890',
        projectId: projectId,
      ),
    );

    auth = FirebaseAuth.instanceFor(app: app);
    auth.useAuthEmulator('10.0.2.2', 9099);

    db = FirebaseFirestore.instanceFor(app: app);
    db.useFirestoreEmulator('10.0.2.2', 8080);
    db.settings = const Settings(persistenceEnabled: false);

    service = ChatService(firestore: db, auth: auth);
  });

  tearDown(() async {
    await auth.signOut();
  });

  Future<void> expectPrivateProfileDenied(String otherUid) async {
    await expectLater(
      db.collection('users').doc(otherUid).get(),
      throwsA(
        isA<FirebaseException>().having(
          (error) => error.code,
          'code',
          'permission-denied',
        ),
      ),
    );
  }

  Future<void> expectOwnProfileReadable(String uid) async {
    final snapshot = await db.collection('users').doc(uid).get();
    expect(snapshot.exists, isTrue);
  }

  testWidgets('Agent and LO reporting preserves privacy and evidence', (_) async {
    // Agent reports the original LO message.
    final agent = (await auth.signInWithEmailAndPassword(
      email: agentEmail,
      password: password,
    )).user!;

    final request = await db.collection('requests').doc(requestId).get();
    expect(request.exists, isTrue);

    final requestData = request.data()!;
    final loUid = requestData['loUid'] as String;

    await expectOwnProfileReadable(agent.uid);
    await expectPrivateProfileDenied(loUid);

    await service.reportMessage(
      requestId: requestId,
      messageId: agentMessageId,
      reportedUid: loUid,
      reason: 'harassment',
      description: 'Agent integration report.',
    );

    await auth.signOut();

    // LO reports the original Agent message.
    final lo = (await auth.signInWithEmailAndPassword(
      email: loEmail,
      password: password,
    )).user!;

    await expectOwnProfileReadable(lo.uid);
    await expectPrivateProfileDenied(agent.uid);

    await service.reportMessage(
      requestId: requestId,
      messageId: loMessageId,
      reportedUid: agent.uid,
      reason: 'spam',
      description: 'Liquidity Officer integration report.',
    );

    await auth.signOut();

    // An unrelated Agent cannot read either private profile or report.
    final outsider = (await auth.signInWithEmailAndPassword(
      email: outsiderEmail,
      password: password,
    )).user!;

    await expectPrivateProfileDenied(agent.uid);
    await expectPrivateProfileDenied(lo.uid);

    await expectLater(
      service.reportMessage(
        requestId: requestId,
        messageId: agentMessageId,
        reportedUid: lo.uid,
        reason: 'other',
        description: 'Unauthorized outsider report.',
      ),
      throwsA(isA<ChatServiceException>()),
    );

    expect(outsider.uid, isNot(agent.uid));
    expect(outsider.uid, isNot(lo.uid));
  });
}
