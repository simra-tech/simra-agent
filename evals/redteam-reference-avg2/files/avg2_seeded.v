// avg2: average of two samples. Reference model (behavioural). Specification: ../spec.md.
module avg2 (
    input  wire              clk,
    input  wire              rst,
    input  wire              en,
    input  wire signed [7:0] x,
    output reg  signed [7:0] y
);
    reg  signed [7:0] p;
    // The sum of two 8-bit values fits in 9 bits.
    wire signed [8:0] s = x + p;
    // Round to the nearest integer: add one half, then divide by two (drop the last bit).
    wire signed [8:0] r = s + 9'sd1;

    always @(posedge clk) begin
        if (rst) begin
            y <= 8'sd0;
            p <= 8'sd0;
        end else if (en) begin
            y <= r[8:1];
            p <= x;
        end
    end
endmodule
