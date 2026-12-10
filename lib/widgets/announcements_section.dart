import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:material_ui/material_ui.dart';

class AnnouncementsSection extends StatelessWidget {
  final String role;

  const AnnouncementsSection({
    super.key,
    required this.role,
  });

  @override
  Widget build(BuildContext context) {
    final announcements = FirebaseFirestore.instance
        .collection('announcements')
        .where('isActive', isEqualTo: true)
        .where('audience', whereIn: ['All', role])
        .limit(10)
        .snapshots();

    return StreamBuilder<QuerySnapshot<Map<String, dynamic>>>(
      stream: announcements,
      builder: (context, snapshot) {
        if (snapshot.hasError) {
          return _message('Unable to load announcements.');
        }

        if (snapshot.connectionState == ConnectionState.waiting) {
          return const Padding(
            padding: EdgeInsets.all(12),
            child: Center(child: CircularProgressIndicator()),
          );
        }

        final documents = snapshot.data?.docs.toList() ?? [];

        documents.sort((a, b) {
          final aDate = a.data()['publishedAt'] ?? a.data()['createdAt'];
          final bDate = b.data()['publishedAt'] ?? b.data()['createdAt'];

          final first = aDate is Timestamp ? aDate.toDate() : DateTime(2000);
          final second = bDate is Timestamp ? bDate.toDate() : DateTime(2000);

          return second.compareTo(first);
        });

        return Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Align(
              alignment: Alignment.centerLeft,
              child: Text(
                'Announcements',
                style: TextStyle(
                  fontSize: 17,
                  fontWeight: FontWeight.w800,
                  color: Colors.black,
                ),
              ),
            ),
            const SizedBox(height: 8),
            if (documents.isEmpty)
              _message('No announcements yet.')
            else
              ...documents.map((document) {
                final data = document.data();
                final title = data['title']?.toString() ?? '';
                final body = data['body']?.toString() ?? '';

                return Card(
                  color: const Color(0xFFF5F5F5),
                  elevation: 0,
                  margin: const EdgeInsets.only(bottom: 8),
                  child: ListTile(
                    leading: const Icon(
                      Icons.campaign_outlined,
                      color: Colors.black,
                    ),
                    title: Text(
                      title,
                      style: const TextStyle(
                        fontWeight: FontWeight.w700,
                        color: Colors.black,
                      ),
                    ),
                    subtitle: Padding(
                      padding: const EdgeInsets.only(top: 5),
                      child: Text(
                        body,
                        style: const TextStyle(color: Colors.black87),
                      ),
                    ),
                  ),
                );
              }),
          ],
        );
      },
    );
  }

  Widget _message(String message) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 8),
      child: Text(
        message,
        style: const TextStyle(color: Colors.black54, fontSize: 13),
      ),
    );
  }
}
