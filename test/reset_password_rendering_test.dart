import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'package:altrafloat/screens/reset_password_page.dart';

const screenshotKey = ValueKey('reset-page-screenshot');

Future<void> captureAndCheckScreen(
  WidgetTester tester,
  String filename,
  Finder fields,
) async {
  print('PIXEL: locating repaint boundary');

  final boundary = tester.renderObject<RenderRepaintBoundary>(
    find.byKey(screenshotKey),
  );

  for (var i = 0; i < 3; i++) {
    print('PIXEL $i: before ensureVisible');
    await tester.ensureVisible(fields.at(i));
    print('PIXEL $i: after ensureVisible');

    await tester.pump(const Duration(milliseconds: 100));
    print('PIXEL $i: after pump');

    print('PIXEL $i: entering runAsync');

    final capture = await tester.runAsync(() async {
      print('PIXEL $i: inside runAsync');
      print('PIXEL $i: before toImage');

      final image = await boundary.toImage(pixelRatio: 1);

      print('PIXEL $i: after toImage');

      try {
        print('PIXEL $i: before PNG conversion');
        final png = await image.toByteData(
          format: ui.ImageByteFormat.png,
        );
        print('PIXEL $i: after PNG conversion');

        print('PIXEL $i: before raw RGBA conversion');
        final pixels = await image.toByteData(
          format: ui.ImageByteFormat.rawRgba,
        );
        print('PIXEL $i: after raw RGBA conversion');

        if (png == null || pixels == null) {
          throw StateError('Could not capture field $i.');
        }

        return (
          png: png,
          pixels: pixels,
          width: image.width,
          height: image.height,
        );
      } finally {
        print('PIXEL $i: disposing image');
        image.dispose();
        print('PIXEL $i: image disposed');
      }
    });

    print('PIXEL $i: returned from runAsync');

    if (capture == null) {
      throw StateError('Image capture returned no result for field $i.');
    }

    print('PIXEL $i: before file writing');

    final fileName = filename.replaceFirst(
      '.png',
      '-field-$i.png',
    );
    final file = File('build/test-screenshots/$fileName');
    file.parent.createSync(recursive: true);
    file.writeAsBytesSync(capture.png.buffer.asUint8List());

    print('PIXEL $i: after file writing');

    final fieldBox = tester.renderObject<RenderBox>(fields.at(i));
    final globalTopLeft = fieldBox.localToGlobal(Offset.zero);
    final localTopLeft = boundary.globalToLocal(globalTopLeft);

    final left = localTopLeft.dx.floor();
    final top = localTopLeft.dy.floor();
    final right = (localTopLeft.dx + fieldBox.size.width).ceil();
    final bottom = (localTopLeft.dy + fieldBox.size.height).ceil();

    print('PIXEL $i: before bounds checks');

    expect(left, greaterThanOrEqualTo(0));
    expect(top, greaterThanOrEqualTo(0));
    expect(right, lessThanOrEqualTo(capture.width));
    expect(bottom, lessThanOrEqualTo(capture.height));

    print('PIXEL $i: after bounds checks');
    print('PIXEL $i: before pixel scan');

    final bytes = capture.pixels.buffer.asUint8List();
    var darkPixels = 0;
    var lightPixels = 0;

    for (var y = top; y < bottom; y += 2) {
      for (var x = left; x < right; x += 2) {
        final offset = (y * capture.width + x) * 4;
        final red = bytes[offset];
        final green = bytes[offset + 1];
        final blue = bytes[offset + 2];

        if (red < 100 && green < 100 && blue < 100) {
          darkPixels++;
        }
        if (red > 220 && green > 220 && blue > 220) {
          lightPixels++;
        }
      }
    }

    print('PIXEL $i: after pixel scan');
    print('FIELD $i dark pixels: $darkPixels');
    print('FIELD $i light pixels: $lightPixels');

    expect(lightPixels, greaterThan(50),
        reason: 'Field $i background was not visibly painted.');
    expect(darkPixels, greaterThan(3),
        reason: 'Field $i text or icon was not visibly painted.');

    print('PIXEL $i: checks completed');
  }
}

Future<void> captureFullPageScreenshot(
  WidgetTester tester,
  String filename,
) async {
  print('CAPTURE 1: locating repaint boundary');

  final boundary = tester.renderObject<RenderRepaintBoundary>(
    find.byKey(screenshotKey),
  );

  expect(boundary.debugNeedsPaint, isFalse);

  print('CAPTURE 2: starting image capture');

  final pngBytes = await tester.runAsync(() async {
    final image = await boundary.toImage(pixelRatio: 1);
    try {
      final data = await image.toByteData(
        format: ui.ImageByteFormat.png,
      );
      if (data == null) {
        throw StateError('PNG conversion returned null.');
      }
      return data.buffer.asUint8List(
        data.offsetInBytes,
        data.lengthInBytes,
      );
    } finally {
      image.dispose();
    }
  });

  print('CAPTURE 3: image capture completed');

  if (pngBytes == null || pngBytes.isEmpty) {
    throw StateError('Screenshot capture returned no image bytes.');
  }

  final file = File('build/test-screenshots/$filename');
  file.parent.createSync(recursive: true);
  file.writeAsBytesSync(pngBytes);

  print('CAPTURE 4: saved ' + file.path +
      ' (' + pngBytes.length.toString() + ' bytes)');
}

Future<void> checkTabletLayout(
  WidgetTester tester, {
  required Size size,
  required String screenshot,
  bool useProductionTheme = false,
  bool whiteSurfaceVariant = false,
}) async {
  tester.view.physicalSize = size;
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);

  print('STAGE 1: before pumpWidget');
  await tester.pumpWidget(
    RepaintBoundary(
      key: screenshotKey,
      child: MaterialApp(
        theme: useProductionTheme
            ? ThemeData(
                useMaterial3: true,
                fontFamily: 'Arial',
                scaffoldBackgroundColor: const Color(0xFFF4FAFF),
                colorScheme: ColorScheme.fromSeed(
                  seedColor: const Color(0xFF0878E8),
                ),
              )
            : null,
        home: ResetPasswordPage(diagnosticWhiteFills: whiteSurfaceVariant),
      ),
    ),
  );
  await tester.pump(const Duration(milliseconds: 100));
  print('STAGE 2: widget pumped');

  expect(tester.takeException(), isNull);

  final fields = find.byType(TextField);
  print('STAGE 3: fields found');
  expect(fields, findsNWidgets(3));

  await captureFullPageScreenshot(tester, screenshot);
  await captureAndCheckScreen(tester, screenshot, fields);

  for (var i = 0; i < 3; i++) {
    final field = fields.at(i);
    print('STAGE 4: before ensureVisible $i');
    await tester.ensureVisible(field);
    print('STAGE 5: after ensureVisible $i');
    await tester.pump(const Duration(milliseconds: 100));

    final rect = tester.getRect(field);
    final widget = tester.widget<TextField>(field);

    print('FIELD $i bounds: $rect');

    expect(rect.width, greaterThan(0));
    expect(rect.height, greaterThan(0));
    expect(rect.left, greaterThanOrEqualTo(0));
    expect(rect.right, lessThanOrEqualTo(size.width));
    expect(rect.top, greaterThanOrEqualTo(0));
    expect(rect.bottom, lessThanOrEqualTo(size.height));

    final decoration = widget.decoration;
    expect(decoration, isNotNull);
    expect(decoration!.filled, isTrue);
    expect(decoration.fillColor, isNotNull);
    expect(field.hitTestable(), findsOneWidget);

    print('STAGE 6: before tap $i');
    await tester.tap(field);
    print('STAGE 7: after tap $i');
    await tester.pump();

    expect(FocusManager.instance.primaryFocus?.hasFocus, isTrue);

    print('STAGE 8: before enterText $i');
    await tester.enterText(field, 'render-check-$i');
    print('STAGE 9: after enterText $i');
    await tester.pump();

    expect(widget.controller!.text, 'render-check-$i');
    expect(tester.takeException(), isNull);
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('portrait tablet rendering diagnostic', (tester) async {
    await checkTabletLayout(
      tester,
      size: const Size(922, 1536),
      screenshot: 'reset-password-portrait.png',
    );
  }, timeout: const Timeout(Duration(seconds: 30)));

  testWidgets('landscape tablet rendering diagnostic', (tester) async {
    await checkTabletLayout(
      tester,
      size: const Size(1536, 922),
      screenshot: 'reset-password-landscape.png',
    );
  }, timeout: const Timeout(Duration(seconds: 30)));

  testWidgets('production theme portrait rendering diagnostic', (tester) async {
    await checkTabletLayout(
      tester,
      size: const Size(922, 1536),
      screenshot: 'reset-password-production-portrait.png',
      useProductionTheme: true,
    );
  }, timeout: const Timeout(Duration(seconds: 30)));

  testWidgets('production theme landscape rendering diagnostic', (tester) async {
    await checkTabletLayout(
      tester,
      size: const Size(1536, 922),
      screenshot: 'reset-password-production-landscape.png',
      useProductionTheme: true,
    );
  }, timeout: const Timeout(Duration(seconds: 30)));


  testWidgets('white-surface portrait comparison', (tester) async {
    await checkTabletLayout(
      tester,
      size: const Size(922, 1536),
      screenshot: 'reset-password-white-portrait.png',
      whiteSurfaceVariant: true,
    );
  }, timeout: const Timeout(Duration(seconds: 30)));

  testWidgets('white-surface landscape comparison', (tester) async {
    await checkTabletLayout(
      tester,
      size: const Size(1536, 922),
      screenshot: 'reset-password-white-landscape.png',
      whiteSurfaceVariant: true,
    );
  }, timeout: const Timeout(Duration(seconds: 30)));

}
