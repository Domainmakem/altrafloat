import 'package:firebase_auth/firebase_auth.dart';
import 'package:material_ui/material_ui.dart';

class ResetPasswordPage extends StatefulWidget {
  final bool diagnosticWhiteFills;

  const ResetPasswordPage({
    super.key,
    this.diagnosticWhiteFills = false,
  });

  @override
  State<ResetPasswordPage> createState() => _ResetPasswordPageState();
}

class _ResetPasswordPageState extends State<ResetPasswordPage> {
  final usernameController = TextEditingController();
  final emailController = TextEditingController();
  final userIdController = TextEditingController();

  bool isSending = false;

  final RegExp emailPattern = RegExp(r'^[^@\s]+@[^@\s]+\.[^@\s]+$');

  @override
  void dispose() {
    usernameController.dispose();
    emailController.dispose();
    userIdController.dispose();
    super.dispose();
  }

  void showMessage(String message) {
    if (!mounted) return;

    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(
        SnackBar(
          content: Text(message),
          behavior: SnackBarBehavior.floating,
          backgroundColor: Colors.black,
        ),
      );
  }

  void showGenericConfirmation() {
    showMessage(
      'If an account matches that email address, a password reset link will be sent. Please check your inbox and spam folder.',
    );
  }

  Future<void> sendResetEmail() async {
    final username = usernameController.text.trim();
    final email = emailController.text.trim();
    final userId = userIdController.text.trim();

    if (username.isEmpty) {
      showMessage('Please enter your username.');
      return;
    }

    if (email.isEmpty || !emailPattern.hasMatch(email)) {
      showMessage('Please enter a valid email address.');
      return;
    }

    if (userId.isEmpty) {
      showMessage('Please enter your User ID.');
      return;
    }

    setState(() {
      isSending = true;
    });

    try {
      await FirebaseAuth.instance.sendPasswordResetEmail(email: email);

      if (!mounted) return;
      showGenericConfirmation();
    } on FirebaseAuthException catch (e) {
      if (!mounted) return;

      switch (e.code) {
        case 'user-not-found':
          showGenericConfirmation();
          break;
        case 'invalid-email':
          showMessage('Please enter a valid email address.');
          break;
        case 'too-many-requests':
          showMessage(
            'Too many attempts. Please wait a while and try again.',
          );
          break;
        case 'network-request-failed':
          showMessage(
            'Connection failed. Please check your internet connection.',
          );
          break;
        default:
          showMessage(
            'Unable to send the reset email right now. Please try again.',
          );
      }
    } catch (_) {
      if (!mounted) return;
      showMessage('Something went wrong. Please try again.');
    } finally {
      if (mounted) {
        setState(() {
          isSending = false;
        });
      }
    }
  }

  InputDecoration fieldDecoration(String label, IconData icon) {
    return InputDecoration(
      labelText: label,
      prefixIcon: Icon(icon, color: Colors.black),
      filled: true,
      fillColor: widget.diagnosticWhiteFills ? Colors.white : Colors.grey.shade100,
      border: OutlineInputBorder(
        borderRadius: BorderRadius.circular(14),
        borderSide: BorderSide.none,
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.white,
      appBar: AppBar(
        backgroundColor: Colors.white,
        elevation: 0,
        foregroundColor: Colors.black,
        title: const Text(
          'Reset Password',
          style: TextStyle(fontWeight: FontWeight.bold),
        ),
      ),
      body: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(20),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              const SizedBox(height: 12),
              const Icon(
                Icons.lock_reset,
                size: 58,
                color: Colors.black,
              ),
              const SizedBox(height: 18),
              const Text(
                'Recover your Altrafloat account',
                textAlign: TextAlign.center,
                style: TextStyle(
                  fontSize: 23,
                  fontWeight: FontWeight.bold,
                  color: Colors.black,
                ),
              ),
              const SizedBox(height: 10),
              const Text(
                'Enter your account details below. A secure password reset link will be sent to your email account.',
                textAlign: TextAlign.center,
                style: TextStyle(
                  color: Colors.black54,
                  fontSize: 15,
                ),
              ),
              const SizedBox(height: 25),
              TextField(
                controller: usernameController,
                textInputAction: TextInputAction.next,
                decoration: fieldDecoration(
                  'Username',
                  Icons.person_outline,
                ),
              ),
              const SizedBox(height: 15),
              TextField(
                controller: emailController,
                keyboardType: TextInputType.emailAddress,
                autocorrect: false,
                enableSuggestions: false,
                textInputAction: TextInputAction.next,
                decoration: fieldDecoration(
                  'Email Address',
                  Icons.email_outlined,
                ),
              ),
              const SizedBox(height: 15),
              TextField(
                controller: userIdController,
                textCapitalization: TextCapitalization.characters,
                textInputAction: TextInputAction.done,
                decoration: fieldDecoration(
                  'User ID (Agent ID / LO ID)',
                  Icons.badge_outlined,
                ),
              ),
              const SizedBox(height: 18),
              Container(
                padding: const EdgeInsets.all(14),
                decoration: BoxDecoration(
                  color: widget.diagnosticWhiteFills ? Colors.white : Colors.grey.shade100,
                  borderRadius: BorderRadius.circular(12),
                ),
                child: const Text(
                  'Important: Please provide the username, email address and User ID (Agent ID / LO ID) linked to your AltraFloat account. These details are collected as part of your account recovery request. Your secure password reset link will be sent to the email address you provide.',
                  style: TextStyle(
                    color: Colors.black87,
                    fontSize: 13,
                    height: 1.5,
                  ),
                ),
              ),
              const SizedBox(height: 24),
              SizedBox(
                height: 52,
                child: ElevatedButton(
                  onPressed: isSending ? null : sendResetEmail,
                  style: ElevatedButton.styleFrom(
                    backgroundColor: Colors.black,
                    foregroundColor: Colors.white,
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(14),
                    ),
                  ),
                  child: isSending
                      ? const SizedBox(
                          width: 23,
                          height: 23,
                          child: CircularProgressIndicator(
                            strokeWidth: 2.5,
                            color: Colors.white,
                          ),
                        )
                      : const Text(
                          'Send Reset Email',
                          style: TextStyle(
                            fontSize: 16,
                            fontWeight: FontWeight.bold,
                          ),
                        ),
                ),
              ),
              const SizedBox(height: 14),
              TextButton(
                onPressed: isSending
                    ? null
                    : () => Navigator.pop(context),
                child: const Text(
                  'Back to Login',
                  style: TextStyle(
                    color: Colors.black,
                    fontWeight: FontWeight.bold,
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
