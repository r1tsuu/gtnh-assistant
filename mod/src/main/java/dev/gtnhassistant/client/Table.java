package dev.gtnhassistant.client;

import com.hfstudio.guidenh.guide.color.ConstantColor;
import com.hfstudio.guidenh.guide.compiler.PageCompiler;
import com.hfstudio.guidenh.guide.document.LytRect;
import com.hfstudio.guidenh.guide.document.block.LytFloatAwareBlock;
import com.hfstudio.guidenh.guide.document.block.LytNode;
import com.hfstudio.guidenh.guide.document.block.LytVBox;
import com.hfstudio.guidenh.guide.document.block.table.LytTable;
import com.hfstudio.guidenh.guide.layout.LayoutContext;
import com.hfstudio.guidenh.guide.render.RenderContext;
import com.hfstudio.guidenh.guide.style.TextAlignment;
import java.util.ArrayList;
import java.util.List;

/**
 * Goes around one of GuideNH's tables, which has all columns equally wide, text right against its lines, and nothing
 * behind it. Here a column is as wide as what's in it, and the rows are striped.
 */
final class Table extends LytVBox {
    private static final int ACROSS = 6, ABOVE = 3, BELOW = 2;
    /** As good as endless, so nothing wraps. */
    private static final int ENDLESS = 1 << 16;
    /** They let what's behind through, so they do on any page. */
    private static final ConstantColor FRAME = new ConstantColor(0x60909090),
            HEAD = new ConstantColor(0x48909090),
            STRIPE = new ConstantColor(0x1C909090);

    private final LytTable table;

    private Table(LytTable table) {
        this.table = table;
        setMarginBottom(table.getMarginBottom());
        table.setMarginBottom(0);
        table.setBorderWidth(0);
        for (var row : table.getChildren()) {
            for (var cell : row.getChildren()) {
                cell.setPaddingLeft(ACROSS);
                cell.setPaddingRight(ACROSS);
                cell.setPaddingTop(ABOVE);
                cell.setPaddingBottom(BELOW);
            }
        }
        append(table);
    }

    /** Puts one around every plain table in there. */
    static void dress(LytNode node) {
        for (var child : List.copyOf(node.getChildren())) {
            if (!(child instanceof LytFloatAwareBlock around && around.getInner() instanceof LytTable table))
                dress(child);
            else if (plain(table)) node.replaceChild(around, PageCompiler.wrapFloatAwareIfNeeded(new Table(table)));
        }
    }

    /** Whether nobody chose its widths, and no cell goes over several columns or rows. */
    private static boolean plain(LytTable table) {
        var columns = table.getColumns();
        return !columns.isEmpty()
                && columns.stream()
                        .allMatch(column -> column.getPreferredWidth() == 0 && column.getPreferredWidthPercent() == 0)
                && table.getChildren().stream()
                        .allMatch(row -> row.getChildren().size() == columns.size());
    }

    @Override
    protected LytRect computeBoxLayout(LayoutContext context, int x, int y, int room) {
        var columns = table.getColumns();
        int[] widths = new int[columns.size()];
        for (var row : table.getChildren()) {
            for (var cell : row.getChildren()) {
                // Text that isn't on the left would go to the far end.
                var style = cell.getStyle();
                cell.modifyStyle(change -> change.alignment(TextAlignment.LEFT));
                int at = cell.getColumnIndex();
                widths[at] =
                        Math.max(widths[at], cell.layout(context, 0, 0, ENDLESS).width());
                cell.setStyle(style);
            }
        }
        int total = 0;
        fit(widths, room);
        for (int i = 0; i < widths.length; i++) {
            columns.get(i).setPreferredWidth(widths[i]);
            total += widths[i];
        }
        return table.layout(context, x, y, total);
    }

    /** Makes the widest columns narrower until they all fit, and leaves the others as they are. */
    static void fit(int[] widths, int room) {
        var wide = new ArrayList<Integer>();
        for (int i = 0; i < widths.length; i++) wide.add(i);
        int left = room;
        while (!wide.isEmpty()) {
            int share = Math.max(1, left / wide.size());
            var fitting = wide.stream().filter(i -> widths[i] <= share).toList();
            if (fitting.isEmpty()) {
                for (int i : wide) widths[i] = share;
                return;
            }
            for (int i : fitting) left -= widths[i];
            wide.removeAll(fitting);
        }
    }

    @Override
    public void render(RenderContext context) {
        var rows = table.getChildren();
        for (int i = 0; i < rows.size(); i++) {
            var at = rows.get(i).getBounds();
            if (i == 0) context.fillRect(at, HEAD);
            else if (i % 2 == 0) context.fillRect(at, STRIPE);
        }
        var all = table.getBounds();
        context.fillRect(all.x(), all.y(), all.width(), 1, FRAME);
        context.fillRect(all.x(), all.bottom() - 1, all.width(), 1, FRAME);
        context.fillRect(all.x(), all.y() + 1, 1, all.height() - 2, FRAME);
        context.fillRect(all.right() - 1, all.y() + 1, 1, all.height() - 2, FRAME);
        super.render(context);
    }
}
