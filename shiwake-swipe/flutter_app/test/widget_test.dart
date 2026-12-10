import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shiwake_swipe/main.dart';

void main() {
  test('アプリのルートウィジェットが生成できる', () {
    expect(const ShiwakeSwipeApp(), isA<StatelessWidget>());
  });
}
